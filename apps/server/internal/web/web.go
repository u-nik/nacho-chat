// Package web serves the built web client. The document is rendered per request: it gets a fresh nonce
// for the content security policy and the public runtime configuration. Everything else is static, and
// what a pod lacks of another build under assets/ comes from the object store (assets.go).
package web

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"path"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/ops"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The build of the web client leaves these two markers in index.html (apps/web/index.html, vite.config.ts).
// The marker of the configuration is a JSON string, quotes included, so that the file is valid before the
// replacement as well.
const (
	noncePlaceholder = "__NACHO_CSP_NONCE__"
	// workerScript is the service worker of the client (apps/web/public/sw.js).
	workerScript = "sw.js"
	// workerPolicy is all the service worker may do: ask the API of its own origin and give a notification
	// pictures of its own origin (the writer's avatar, the badge). It loads no further script and calls no
	// other host, whatever a push or a page tells it.
	workerPolicy = "default-src 'none'; connect-src 'self'; img-src 'self'"
	// scriptPolicy goes with every script under assets/. A page ignores it; a worker started from one of them
	// (those that read long messages, highlight code and draw formulas, apps/web/src/lib/markdown-worker.ts,
	// highlight-worker.ts and formula-worker.ts) is bound by it and may load and call nothing.
	scriptPolicy = "default-src 'none'"
	// filePolicy goes with every other file under assets/. A stylesheet, font or image is not bound by it; a file
	// opened as a page is, and runs nothing: the object store answers for other builds (5.12), and whatever lies
	// there under a name of the right form would otherwise be a page of the application.
	filePolicy        = "default-src 'none'; sandbox"
	configPlaceholder = `"__NACHO_PUBLIC_CONFIG__"`
	// policyGroup names the address for violations of the policy in the headers of a document. Not "default": to that
	// one browsers would also send reports of other kinds.
	policyGroup = "csp"
	// manifestFile is the web app manifest of the client (apps/web/public/manifest.webmanifest): with it, browsers
	// install the client as an app. api serves it with the name of the installation.
	manifestFile = "manifest.webmanifest"
	// manifestType is the media type of a manifest; Go's table of types does not know the extension.
	manifestType = "application/manifest+json"
)

// PublicConfig is what the client may know at runtime. It is readable by everyone; no secrets.
type PublicConfig struct {
	Build string `json:"build"`
	// Registration says whether anybody may register on this installation; without, the client offers no
	// registration.
	Registration bool `json:"registration"`
	// AppName is the name of the app, as in the manifest: the installation's own or the product name.
	AppName string `json:"appName"`
	// LinkPreviews says whether the installation offers link previews; without, the settings of a Space
	// leave out the switch for them.
	LinkPreviews bool `json:"linkPreviews"`
	// OutboundIntegrations says whether the installation calls the systems of a Space; without, it runs no custom
	// command, and the client says so where they are managed.
	OutboundIntegrations bool `json:"outboundIntegrations"`
	// Captcha says whether the built-in registration asks for the captcha (docs/specification.md 5.3).
	Captcha bool `json:"captcha"`
	// PasswordSignIn says whether people sign in with a password of Nacho's own; without, only the providers sign in.
	PasswordSignIn bool `json:"passwordSignIn"`
	// Providers are the identity providers of the built-in sign-in, in their order: the buttons of the sign-in page.
	Providers []SignInProvider `json:"providers"`
	// Calls says whether the installation has a media server for audio and video calls; without, the client offers
	// none.
	Calls bool `json:"calls"`
	// ConnectedApplications says whether people may connect applications (docs/specification.md 3.30); without, the
	// client shows nothing of it.
	ConnectedApplications bool `json:"connectedApplications"`
	// ClientErrorReports says whether the client reports its errors (docs/specification.md 4.4). Only pods with the
	// route name it, so that a client of the next release reports to none that lacks it.
	ClientErrorReports bool `json:"clientErrorReports"`
	// PartsOfWords says whether the search in messages also finds words inside other words, because the installation has a
	// search engine (docs/specification.md 3.12); the client explains the search by it.
	PartsOfWords bool `json:"partsOfWords"`
}

// SignInProvider is a button of the sign-in page: the provider's ID, for its address, and its name.
type SignInProvider struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// Features are what an installation can switch off and the client needs to know about.
type Features struct {
	LinkPreviews         bool
	OutboundIntegrations bool
	// Captcha: the built-in registration has a captcha.
	Captcha bool
	// PasswordSignIn and Providers: how the built-in sign-in lets people in.
	PasswordSignIn bool
	Providers      []SignInProvider
	// Calls is where browsers reach the media server of calls, nil where the installation has none.
	Calls *url.URL
	// ConnectedApplications: people may connect applications.
	ConnectedApplications bool
	// ClientErrorReports: the client reports its errors, and browsers what the content security policy blocked.
	ClientErrorReports bool
	// PartsOfWords: the installation has a search engine.
	PartsOfWords bool
}

type Site struct {
	index []byte
	// manifest is the manifest with the name of the app, manifestTag its entity tag: the browser asks again
	// on every visit and gets 304 as long as nothing changed.
	manifest    []byte
	manifestTag string
	files       http.Handler
	root        fs.FS
	public      *urls.Public
	// fileOrigin is where browsers reach the object store.
	fileOrigin string
	// mediaOrigins are where browsers reach the media server of calls, over WebSocket and HTTPS, each with a space
	// before it; empty without calls.
	mediaOrigins string
	// permissions is the Permissions-Policy of a document (permissionsPolicy).
	permissions string
	// policyReports is where browsers report what the content security policy blocked; empty without reports.
	policyReports string
	// own are the names of the files under assets/ of this build, sorted.
	own []string
	// assets are the files of every build in the object store; nil serves only those of this build.
	assets    *Assets
	published atomic.Bool
	started   time.Time
	// again is how often a running pod publishes again.
	again time.Duration
	// unpublished keeps the log readable while publishing fails again and again.
	unpublished ops.Seldom
	now         func() time.Time
	// appName is the name of the app, the installation's own or the product name.
	appName string
}

// AppName is the name of the app: the installation's own or the product name of the build.
func (s *Site) AppName() string {
	return s.appName
}

// NewSite serves the web client built into dir. fileOrigin is the origin of the object store as browsers
// reach it: the client uploads files there and shows images from there (docs/specification.md 5.10). appName
// is the name under which browsers install the app; empty keeps the product name of the build. features say what the
// installation offers of what it can switch off. assets answer for files of other builds; nil leaves them 404.
func NewSite(dir string, public *urls.Public, fileOrigin string, registration installation.Registration, appName string, features Features, assets *Assets) (*Site, error) {
	root := os.DirFS(dir)
	index, err := fs.ReadFile(root, "index.html")
	if err != nil {
		return nil, fmt.Errorf("web client: %w", err)
	}
	own, err := assetsOf(root)
	if err != nil {
		return nil, err
	}
	if !bytes.Contains(index, []byte(noncePlaceholder)) || !bytes.Contains(index, []byte(configPlaceholder)) {
		return nil, errors.New("web client: index.html lacks the markers for nonce and public configuration")
	}
	manifest, name, err := renderManifest(root, appName)
	if err != nil {
		return nil, err
	}
	// encoding/json escapes <, > and & by default, so the value is safe inside a script element.
	config, err := json.Marshal(PublicConfig{
		Build:                 buildinfo.Build,
		Registration:          registration.Offered(),
		AppName:               name,
		LinkPreviews:          features.LinkPreviews,
		OutboundIntegrations:  features.OutboundIntegrations,
		Captcha:               features.Captcha,
		PasswordSignIn:        features.PasswordSignIn,
		Providers:             append([]SignInProvider{}, features.Providers...),
		Calls:                 features.Calls != nil,
		ConnectedApplications: features.ConnectedApplications,
		ClientErrorReports:    features.ClientErrorReports,
		PartsOfWords:          features.PartsOfWords,
	})
	if err != nil {
		return nil, err
	}
	index = bytes.ReplaceAll(index, []byte(configPlaceholder), config)
	sum := sha256.Sum256(manifest)
	var policyReports string
	if features.ClientErrorReports {
		policyReports = public.PolicyReports(buildinfo.Build)
	}
	return &Site{
		index:         index,
		manifest:      manifest,
		manifestTag:   `"` + hex.EncodeToString(sum[:8]) + `"`,
		files:         http.FileServerFS(root),
		root:          root,
		public:        public,
		fileOrigin:    fileOrigin,
		mediaOrigins:  mediaOrigins(features.Calls),
		permissions:   permissionsPolicy(features.Calls != nil),
		policyReports: policyReports,
		own:           own,
		assets:        assets,
		started:       time.Now(),
		again:         publishInterval,
		now:           time.Now,
		appName:       name,
	}, nil
}

// assetsOf returns the names of the files under assets/ of a build, sorted. It refuses one that pods of other
// builds could not serve: in a directory below, without the hash of its content in its name, or too large.
func assetsOf(root fs.FS) ([]string, error) {
	entries, err := fs.ReadDir(root, "assets")
	if errors.Is(err, fs.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("web client: %w", err)
	}
	names := make([]string, 0, len(entries))
	for _, entry := range entries {
		info, err := entry.Info()
		if err != nil {
			return nil, fmt.Errorf("web client: %w", err)
		}
		if !info.Mode().IsRegular() || !isAssetName(entry.Name()) {
			return nil, fmt.Errorf("web client: assets/%s is not a file named <name>-<hash>.<extension> of at most %d characters", entry.Name(), maxNameLength)
		}
		if info.Size() > maxAssetSize {
			return nil, fmt.Errorf("web client: assets/%s is larger than %d bytes, more than pods of other builds serve", entry.Name(), maxAssetSize)
		}
		names = append(names, entry.Name())
	}
	// fs.ReadDir sorts by name already.
	return names, nil
}

// Publish puts the files of this build under assets/ into the object store and keeps them there while the
// pod runs: at once, after a failure again soon (publishRetry), otherwise every publishInterval, so that they
// also reach the period that begins while it runs. It returns when ctx ends.
func (s *Site) Publish(ctx context.Context) {
	if s.assets == nil {
		return
	}
	failures := 0
	for {
		uploaded, err := s.assets.publish(ctx, s.root, s.own)
		if ctx.Err() != nil {
			return
		}
		wait := s.again
		if err != nil {
			// Without the object store, this fails every publishRetry for as long as the pod runs.
			if s.unpublished.Due(time.Now(), time.Minute) {
				slog.WarnContext(ctx, "files of the web client are not in the object store yet", "error", err)
			}
			wait = min(publishRetry, time.Second<<min(failures, 4))
			failures++
		} else {
			if !s.published.Swap(true) || uploaded > 0 {
				slog.InfoContext(ctx, "files of the web client are in the object store", "uploaded", uploaded)
			}
			failures = 0
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// Ready says whether the pod may take requests as far as the web client is concerned: once the files of its
// build are in the object store, so that pods of other builds find them, or once publishWait has passed
// without (docs/specification.md 5.12).
func (s *Site) Ready() error {
	if s.assets == nil || s.published.Load() || s.now().Sub(s.started) >= publishWait {
		return nil
	}
	return errors.New("files of the web client are not in the object store yet")
}

// renderManifest reads the manifest of the build and gives it the name of the installation. It returns the
// manifest and the name that applies: appName, or the product name the build carries.
func renderManifest(root fs.FS, appName string) ([]byte, string, error) {
	raw, err := fs.ReadFile(root, manifestFile)
	if err != nil {
		return nil, "", fmt.Errorf("web client: %w", err)
	}
	var manifest map[string]json.RawMessage
	var product string
	if err := json.Unmarshal(raw, &manifest); err != nil {
		return nil, "", fmt.Errorf("web client: %s: %w", manifestFile, err)
	}
	if err := json.Unmarshal(manifest["name"], &product); err != nil || product == "" {
		return nil, "", fmt.Errorf("web client: %s names no app", manifestFile)
	}
	if appName == "" {
		return raw, product, nil
	}
	name, err := json.Marshal(appName)
	if err != nil {
		return nil, "", err
	}
	// The short name stands under the icon; the installation's name is short enough for it (config.appName).
	manifest["name"] = name
	manifest["short_name"] = name
	rendered, err := json.Marshal(manifest)
	if err != nil {
		return nil, "", err
	}
	return rendered, appName, nil
}

// mediaOrigins are the origins under which the page reaches the media server: its signalling over WebSocket, and
// over HTTPS what the client library asks when a connection fails.
func mediaOrigins(calls *url.URL) string {
	if calls == nil {
		return ""
	}
	return " wss://" + calls.Host + " https://" + calls.Host
}

// permissionsPolicy lets the page itself, and nothing it embeds, use camera and microphone, with which it records clips,
// and the screen where the installation has calls (docs/specification.md 4.2).
func permissionsPolicy(calls bool) string {
	screen := "()"
	if calls {
		screen = "(self)"
	}
	return "camera=(self), microphone=(self), display-capture=" + screen
}

func newNonce() string {
	var raw [16]byte
	// crypto/rand.Read never fails on supported platforms; it aborts the program instead.
	_, _ = rand.Read(raw[:])
	return base64.StdEncoding.EncodeToString(raw[:])
}

// linkPages are the routes of the client that take a link from an email (docs/specification.md 5.3): they load
// nothing from elsewhere, not even from the object store or the media server, and send no referrer.
var linkPages = []string{"create-password", "reset-password", "confirm-email", "confirm-identity"}

func (s *Site) policy(nonce string, linkPage bool) string {
	files, media := " "+s.fileOrigin, s.mediaOrigins
	if linkPage {
		files, media = "", ""
	}
	directives := []string{
		"default-src 'self'",
		"script-src 'self' 'nonce-" + nonce + "'",
		"style-src 'self' 'nonce-" + nonce + "'",
		// An image of a message is a route of the API that redirects to the object store. The desktop app reads the
		// file host from here (apps/desktop/src-tauri/src/policy.rs, file_origin_from_csp).
		"img-src 'self' data: blob:" + files,
		// Audio and video of a message come the same way; blob: is a clip somebody has just recorded.
		"media-src 'self' blob:" + files,
		"font-src 'self'",
		"manifest-src 'self'",
		"connect-src 'self' " + s.public.WebSocketOrigin() + files + media,
		"object-src 'none'",
		"base-uri 'none'",
		// The confirmation of the desktop app's sign-in is a form whose answer leads into the app (nacho://): browsers
		// check where a form's redirects go against this directive as well.
		"form-action 'self' nacho:",
		"frame-ancestors 'none'",
	}
	if s.policyReports != "" {
		// Browsers that know report-to pass over report-uri; the others know only that.
		directives = append(directives, "report-uri "+s.policyReports, "report-to "+policyGroup)
	}
	return strings.Join(directives, "; ")
}

func (s *Site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")

	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if file, ok := strings.CutPrefix(name, "assets/"); ok {
		if _, own := slices.BinarySearch(s.own, file); own {
			assetHeaders(w.Header(), file)
			s.files.ServeHTTP(w, r)
			return
		}
		// A file of another build: the object store has it if a pod of that build has published it. Only a
		// name the build could have written is asked for there; index.html always comes from this build.
		if s.assets != nil && isAssetName(file) {
			s.assets.serve(w, r, file)
			return
		}
		notThere(w, r)
		return
	}
	if name == manifestFile {
		header := w.Header()
		header.Set("Content-Type", manifestType)
		// The name can change with the configuration of the next start: the browser asks every time.
		header.Set("Cache-Control", "no-cache")
		header.Set("ETag", s.manifestTag)
		http.ServeContent(w, r, manifestFile, time.Time{}, bytes.NewReader(s.manifest))
		return
	}
	if name != "" && name != "index.html" && path.Ext(name) != "" {
		if info, err := fs.Stat(s.root, name); err == nil && !info.IsDir() {
			w.Header().Set("Cache-Control", "no-cache")
			if name == workerScript {
				w.Header().Set("Content-Security-Policy", workerPolicy)
			}
			s.files.ServeHTTP(w, r)
			return
		}
		notThere(w, r)
		return
	}

	// Every other path is a route of the client.
	nonce := newNonce()
	header := w.Header()
	header.Set("Content-Type", "text/html; charset=utf-8")
	header.Set("Cache-Control", "no-store")
	linkPage := slices.Contains(linkPages, name)
	header.Set("Content-Security-Policy", s.policy(nonce, linkPage))
	if s.policyReports != "" {
		header.Set("Reporting-Endpoints", policyGroup+`="`+s.policyReports+`"`)
	}
	if linkPage {
		header.Set("Referrer-Policy", "no-referrer")
	} else {
		header.Set("Referrer-Policy", "same-origin")
	}
	header.Set("Cross-Origin-Opener-Policy", "same-origin")
	header.Set("Permissions-Policy", s.permissions)
	if r.Method == http.MethodHead {
		return
	}
	// A failed write means the browser is gone; there is nobody left to tell.
	_, _ = w.Write(bytes.ReplaceAll(s.index, []byte(noncePlaceholder), []byte(nonce)))
}
