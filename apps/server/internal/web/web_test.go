package web

import (
	"encoding/json"
	"fmt"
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

// manifest is how the build writes it (apps/web/scripts/app-manifest.mjs), shortened.
const manifest = `{
  "id": "/",
  "name": "Nacho",
  "short_name": "Nacho",
  "start_url": "/",
  "display": "standalone",
  "icons": [{ "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" }]
}
`

func newSite(t *testing.T, index string) (*Site, error) {
	t.Helper()
	return newSiteWith(t, index, installation.Registration{Mode: installation.RegistrationOpen})
}

func newSiteWith(t *testing.T, index string, registration installation.Registration) (*Site, error) {
	t.Helper()
	return newSiteFrom(t, map[string]string{"index.html": index}, registration, "")
}

// newSiteFrom builds a site from the usual files of a build, with those in replaced replaced; an empty
// content leaves the file out.
func newSiteFrom(t *testing.T, replaced map[string]string, registration installation.Registration, appName string) (*Site, error) {
	t.Helper()
	dir := t.TempDir()
	files := map[string]string{
		"index.html":                document,
		"manifest.webmanifest":      manifest,
		"favicon.svg":               "<svg/>",
		"icon-192.png":              "\x89PNG",
		"sw.js":                     "self.skipWaiting()",
		"assets/index-abc12345.js":  "console.log(1)",
		"assets/index-abc12345.css": "body{}",
	}
	for name, content := range replaced {
		files[name] = content
	}
	for name, content := range files {
		if content == "" {
			continue
		}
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
	return NewSite(dir, urls.New(origin), "https://files.nacho.example", registration, appName, Features{LinkPreviews: true, OutboundIntegrations: true}, nil)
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
		if !strings.Contains(body, `<script id="public-config" type="application/json">{"build":"dev","registration":true,"appName":"Nacho","linkPreviews":true,"outboundIntegrations":true,"captcha":false,"passwordSignIn":false,"providers":[],"calls":false,"connectedApplications":false,"clientErrorReports":false,"partsOfWords":false}</script>`) {
			t.Errorf("%s: public configuration missing: %s", target, body)
		}
		policy := response.Header().Get("Content-Security-Policy")
		match := nonceInPolicy.FindStringSubmatch(policy)
		if match == nil || !strings.Contains(body, `nonce="`+match[1]+`"`) {
			t.Errorf("%s: nonce of the policy is not the one in the document; policy %q", target, policy)
		}
		for _, directive := range []string{
			"default-src 'self'", "object-src 'none'", "frame-ancestors 'none'",
			// The browser loads the manifest of the app only from the application's own origin.
			"manifest-src 'self'",
			// Uploads go to the object store, and images of messages come from there.
			"connect-src 'self' wss://app.nacho.example https://files.nacho.example",
			"img-src 'self' data: blob: https://files.nacho.example",
			"media-src 'self' blob: https://files.nacho.example",
			// The confirmation of the desktop app's sign-in leads from a form into the app.
			"form-action 'self' nacho:",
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

// Where the installation takes reports, the browser sends what the policy of any document blocked to the route of api,
// with the build of the document, in the way it knows; otherwise the headers name no such place.
func TestTheBrowserReportsWhatThePolicyBlocked(t *testing.T) {
	const address = "https://app.nacho.example/api/v1/csp-reports?build=dev"
	dir := t.TempDir()
	for name, content := range map[string]string{"index.html": document, "manifest.webmanifest": manifest} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	for _, switchedOn := range []bool{true, false} {
		site, err := NewSite(dir, urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}), "https://files.nacho.example",
			installation.Registration{}, "", Features{ClientErrorReports: switchedOn}, nil)
		if err != nil {
			t.Fatal(err)
		}
		if body := serve(site, http.MethodGet, "/").Body.String(); !strings.Contains(body, fmt.Sprintf(`"clientErrorReports":%t,"partsOfWords":false}`, switchedOn)) {
			t.Errorf("reports %t: public configuration %s", switchedOn, body)
		}
		for _, target := range []string{"/", "/s/acme/c/general", "/reset-password"} {
			header := serve(site, http.MethodGet, target).Header()
			policy := header.Get("Content-Security-Policy")
			if named := strings.HasSuffix(policy, "; report-uri "+address+"; report-to csp"); named != switchedOn {
				t.Errorf("%s, reports %t: policy %q", target, switchedOn, policy)
			}
			want := ""
			if switchedOn {
				want = `csp="` + address + `"`
			}
			if got := header.Get("Reporting-Endpoints"); got != want {
				t.Errorf("%s, reports %t: Reporting-Endpoints %q, want %q", target, switchedOn, got, want)
			}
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
		// The page does not list which domains may register.
		if strings.Contains(body, "example.com") {
			t.Errorf("%s: the page names the domains: %s", mode, body)
		}
	}
}

// The manifest carries the product name of the build, or the installation's own name in its place; the browser
// recognizes it by its type and asks for it again on every visit.
func TestManifestNamesTheApp(t *testing.T) {
	for appName, want := range map[string]string{"": "Nacho", "Acme Chat": "Acme Chat", `Ñacho "<Büro>"`: `Ñacho "<Büro>"`} {
		site, err := newSiteFrom(t, nil, installation.Registration{Mode: installation.RegistrationOpen}, appName)
		if err != nil {
			t.Fatal(err)
		}
		response := serve(site, http.MethodGet, "/manifest.webmanifest")
		if response.Code != http.StatusOK {
			t.Fatalf("%q: status %d", appName, response.Code)
		}
		if got := response.Header().Get("Content-Type"); got != "application/manifest+json" {
			t.Errorf("%q: content type %q", appName, got)
		}
		if got := response.Header().Get("Cache-Control"); got != "no-cache" {
			t.Errorf("%q: cache %q", appName, got)
		}
		if got := response.Header().Get("X-Content-Type-Options"); got != "nosniff" {
			t.Errorf("%q: nosniff %q", appName, got)
		}
		var served struct {
			ID        string `json:"id"`
			Name      string `json:"name"`
			ShortName string `json:"short_name"`
			StartURL  string `json:"start_url"`
			Icons     []struct {
				Src string `json:"src"`
			} `json:"icons"`
		}
		if err := json.Unmarshal(response.Body.Bytes(), &served); err != nil {
			t.Fatalf("%q: %v: %s", appName, err, response.Body)
		}
		if served.Name != want || served.ShortName != want {
			t.Errorf("%q: name %q, short name %q, want %q", appName, served.Name, served.ShortName, want)
		}
		// Everything else stays as the build wrote it.
		if served.ID != "/" || served.StartURL != "/" || len(served.Icons) != 1 || served.Icons[0].Src != "/icon-192.png" {
			t.Errorf("%q: manifest changed beyond the name: %s", appName, response.Body)
		}
		// The page knows the same name: it ends the window title with it.
		body := serve(site, http.MethodGet, "/").Body.String()
		name, err := json.Marshal(want)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(body, `"appName":`+string(name)) {
			t.Errorf("%q: public configuration lacks the name: %s", appName, body)
		}
	}
}

// As long as the manifest stays the same, the browser's copy holds; a HEAD request gets the headers without it.
func TestManifestRevalidates(t *testing.T) {
	site, err := newSite(t, document)
	if err != nil {
		t.Fatal(err)
	}
	first := serve(site, http.MethodGet, "/manifest.webmanifest")
	tag := first.Header().Get("ETag")
	if tag == "" {
		t.Fatal("the manifest has no entity tag")
	}
	request := httptest.NewRequest(http.MethodGet, "/manifest.webmanifest", nil)
	request.Header.Set("If-None-Match", tag)
	again := httptest.NewRecorder()
	site.ServeHTTP(again, request)
	if again.Code != http.StatusNotModified {
		t.Errorf("revalidation: status %d, want 304", again.Code)
	}
	head := serve(site, http.MethodHead, "/manifest.webmanifest")
	if head.Code != http.StatusOK || head.Body.Len() != 0 || head.Header().Get("Content-Type") != "application/manifest+json" {
		t.Errorf("HEAD: status %d, %d bytes, type %q", head.Code, head.Body.Len(), head.Header().Get("Content-Type"))
	}
	other, err := newSiteFrom(t, nil, installation.Registration{Mode: installation.RegistrationOpen}, "Acme Chat")
	if err != nil {
		t.Fatal(err)
	}
	if serve(other, http.MethodGet, "/manifest.webmanifest").Header().Get("ETag") == tag {
		t.Error("another name keeps the entity tag: browsers would keep the old name")
	}
}

// A build without a manifest that names the app is not one api serves: browsers could no longer install it.
func TestNewSiteRefusesBuildWithoutManifest(t *testing.T) {
	registration := installation.Registration{Mode: installation.RegistrationOpen}
	for reason, content := range map[string]string{
		"missing":    "",
		"not JSON":   "{",
		"no name":    `{"short_name": "Nacho"}`,
		"empty name": `{"name": ""}`,
		"other type": `{"name": 1}`,
	} {
		if _, err := newSiteFrom(t, map[string]string{"manifest.webmanifest": content}, registration, ""); err == nil {
			t.Errorf("%s: NewSite accepted the build", reason)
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

// The pages that take a link from an email load nothing from the object store and send no referrer
// (docs/specification.md 5.3); every other page keeps its policy.
func TestThePagesOfLinksLoadNothingFromElsewhere(t *testing.T) {
	site, err := newSite(t, document)
	if err != nil {
		t.Fatal(err)
	}
	for _, target := range []string{"/create-password", "/reset-password", "/confirm-email", "/confirm-identity"} {
		header := serve(site, http.MethodGet, target).Header()
		if header.Get("Referrer-Policy") != "no-referrer" {
			t.Errorf("%s: Referrer-Policy %q", target, header.Get("Referrer-Policy"))
		}
		if policy := header.Get("Content-Security-Policy"); strings.Contains(policy, "files.nacho.example") || !strings.Contains(policy, "img-src 'self' data: blob:;") || !strings.Contains(policy, "media-src 'self' blob:;") {
			t.Errorf("%s: policy %q", target, policy)
		}
	}
	header := serve(site, http.MethodGet, "/sign-in").Header()
	if header.Get("Referrer-Policy") != "same-origin" || !strings.Contains(header.Get("Content-Security-Policy"), "img-src 'self' data: blob: https://files.nacho.example") {
		t.Errorf("/sign-in: %q, %q", header.Get("Referrer-Policy"), header.Get("Content-Security-Policy"))
	}
}

// The page, and nothing it embeds, may use camera and microphone, with which it records clips. Where the installation has
// calls, it reaches the media server and may use the screen too; without calls, nobody may.
func TestCallsOpenTheMediaServerAndTheDevices(t *testing.T) {
	site, err := newSite(t, document)
	if err != nil {
		t.Fatal(err)
	}
	response := serve(site, http.MethodGet, "/")
	if got := response.Header().Get("Permissions-Policy"); got != "camera=(self), microphone=(self), display-capture=()" {
		t.Errorf("without calls: Permissions-Policy %q", got)
	}
	if policy := response.Header().Get("Content-Security-Policy"); strings.Contains(policy, "calls.") {
		t.Errorf("without calls, the policy names a media server: %q", policy)
	}

	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte(document), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.webmanifest"), []byte(manifest), 0o644); err != nil {
		t.Fatal(err)
	}
	calls := &url.URL{Scheme: "https", Host: "calls.nacho.example"}
	site, err = NewSite(dir, urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}), "https://files.nacho.example",
		installation.Registration{}, "", Features{Calls: calls, ConnectedApplications: true}, nil)
	if err != nil {
		t.Fatal(err)
	}
	response = serve(site, http.MethodGet, "/")
	if got := response.Header().Get("Permissions-Policy"); got != "camera=(self), microphone=(self), display-capture=(self)" {
		t.Errorf("with calls: Permissions-Policy %q", got)
	}
	want := "connect-src 'self' wss://app.nacho.example https://files.nacho.example wss://calls.nacho.example https://calls.nacho.example"
	if policy := response.Header().Get("Content-Security-Policy"); !strings.Contains(policy, want) {
		t.Errorf("with calls: policy %q lacks %q", policy, want)
	}
	if body := response.Body.String(); !strings.Contains(body, `"calls":true,"connectedApplications":true,`) {
		t.Errorf("with calls and connected applications: public configuration %s", body)
	}
	// The pages that take a link from an email reach the media server as little as the object store.
	for _, page := range linkPages {
		if policy := serve(site, http.MethodGet, "/"+page).Header().Get("Content-Security-Policy"); policy == "" || strings.Contains(policy, "calls.nacho.example") {
			t.Errorf("/%s with calls: policy %q", page, policy)
		}
	}
}
