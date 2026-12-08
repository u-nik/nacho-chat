// Package web serves the built web client. The document is rendered per request: it gets a fresh nonce
// for the content security policy and the public runtime configuration. Everything else is static.
package web

import (
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"path"
	"strings"

	"github.com/u-nik/nacho-chat/apps/server/internal/buildinfo"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// The build of the web client leaves these two markers in index.html (apps/web/index.html, vite.config.ts).
// The marker of the configuration is a JSON string, quotes included, so that the file is valid before the
// replacement as well.
const (
	noncePlaceholder = "__NACHO_CSP_NONCE__"
	// workerScript is the service worker of the client (apps/web/public/sw.js).
	workerScript = "sw.js"
	// workerPolicy is all the service worker may do: ask the API of its own origin. It loads no further
	// script and calls no other host, whatever a push or a page tells it.
	workerPolicy = "default-src 'none'; connect-src 'self'"
	// scriptPolicy goes with every script under assets/. A page ignores it; a worker started from one of them
	// (the one that reads long messages, apps/web/src/lib/markdown-worker.ts) is bound by it and may load and
	// call nothing.
	scriptPolicy      = "default-src 'none'"
	configPlaceholder = `"__NACHO_PUBLIC_CONFIG__"`
)

// PublicConfig is what the client may know at runtime. It is readable by everyone; no secrets.
type PublicConfig struct {
	Build string `json:"build"`
	// AccountConsoleURL is where a person changes what Keycloak holds: address, password, second factors.
	AccountConsoleURL string `json:"accountConsoleUrl"`
	// Registration says whether anybody may register on this installation; without, the client offers no
	// registration.
	Registration bool `json:"registration"`
}

type Site struct {
	index  []byte
	files  http.Handler
	root   fs.FS
	public *urls.Public
	// fileOrigin is where browsers reach the object store.
	fileOrigin string
}

// NewSite serves the web client built into dir. fileOrigin is the origin of the object store as browsers
// reach it: the client uploads files there and shows images from there (docs/specification.md 5.10).
func NewSite(dir string, public *urls.Public, accountConsoleURL, fileOrigin string, registration installation.Registration) (*Site, error) {
	root := os.DirFS(dir)
	index, err := fs.ReadFile(root, "index.html")
	if err != nil {
		return nil, fmt.Errorf("web client: %w", err)
	}
	if !bytes.Contains(index, []byte(noncePlaceholder)) || !bytes.Contains(index, []byte(configPlaceholder)) {
		return nil, errors.New("web client: index.html lacks the markers for nonce and public configuration")
	}
	// encoding/json escapes <, > and & by default, so the value is safe inside a script element.
	config, err := json.Marshal(PublicConfig{
		Build:             buildinfo.Build,
		AccountConsoleURL: accountConsoleURL,
		Registration:      registration.Offered(),
	})
	if err != nil {
		return nil, err
	}
	index = bytes.ReplaceAll(index, []byte(configPlaceholder), config)
	return &Site{index: index, files: http.FileServerFS(root), root: root, public: public, fileOrigin: fileOrigin}, nil
}

func newNonce() string {
	var raw [16]byte
	// crypto/rand.Read never fails on supported platforms; it aborts the program instead.
	_, _ = rand.Read(raw[:])
	return base64.StdEncoding.EncodeToString(raw[:])
}

func (s *Site) policy(nonce string) string {
	return strings.Join([]string{
		"default-src 'self'",
		"script-src 'self' 'nonce-" + nonce + "'",
		"style-src 'self' 'nonce-" + nonce + "'",
		// An image of a message is a route of the API that redirects to the object store.
		"img-src 'self' data: blob: " + s.fileOrigin,
		"font-src 'self'",
		"connect-src 'self' " + s.public.WebSocketOrigin() + " " + s.fileOrigin,
		"object-src 'none'",
		"base-uri 'none'",
		"form-action 'self'",
		"frame-ancestors 'none'",
	}, "; ")
}

func (s *Site) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")

	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if strings.HasPrefix(name, "assets/") {
		// File names under assets/ carry a hash of their content.
		w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		if path.Ext(name) == ".js" {
			w.Header().Set("Content-Security-Policy", scriptPolicy)
		}
		s.files.ServeHTTP(w, r)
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
		http.NotFound(w, r)
		return
	}

	// Every other path is a route of the client.
	nonce := newNonce()
	header := w.Header()
	header.Set("Content-Type", "text/html; charset=utf-8")
	header.Set("Cache-Control", "no-store")
	header.Set("Content-Security-Policy", s.policy(nonce))
	header.Set("Referrer-Policy", "same-origin")
	header.Set("Cross-Origin-Opener-Policy", "same-origin")
	if r.Method == http.MethodHead {
		return
	}
	// A failed write means the browser is gone; there is nobody left to tell.
	_, _ = w.Write(bytes.ReplaceAll(s.index, []byte(noncePlaceholder), []byte(nonce)))
}
