package auth

import (
	"context"
	"encoding/json"
	"errors"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/validate"
)

// Connected applications introduce themselves with an address (docs/specification.md 3.30, 5.3): client_id is the
// https address of a document about the application, its Client ID Metadata Document, whose host vouches for it. An
// application without one, or an installation without a way out, is named in the values of the installation instead.
// Nobody registers an application here.

const (
	// maxClientIDLength and maxRedirectURILength bound what an application introduces itself with.
	maxClientIDLength    = 500
	maxRedirectURILength = 500
	// maxApplicationName is how many characters of an application's name are kept.
	maxApplicationName = 80
	// maxMetadataBytes bounds the document of an application; real ones have about one kilobyte.
	maxMetadataBytes = 16 << 10
	// metadataLifetime is how long a pod uses a document before it reads it again, maxMetadataEntries how many it keeps.
	metadataLifetime   = 5 * time.Minute
	maxMetadataEntries = 200
)

var (
	// ErrUnknownApplication means that client_id leads to no application: not named by the installation, no address of a
	// document, or a document that cannot be read or does not name this address as its own.
	ErrUnknownApplication = errors.New("auth: unknown application")
	// ErrReturnAddress means that the application does not list the address the browser should go back to.
	ErrReturnAddress = errors.New("auth: return address is not the application's")
)

// Application is an application a person may let into Nacho.
type Application struct {
	// ClientID is how it introduces itself: the address of its document, or the name the installation gave it.
	ClientID string
	// Name is what people read. It proves nothing: Host does.
	Name string
	// Host is the host its identity comes from; empty for an application the installation named.
	Host string
	// RedirectURIs are the addresses the browser may go back to with a code.
	RedirectURIs []string
}

// MetadataFetcher reads the document of an application from its address (outbound.Client).
type MetadataFetcher interface {
	Get(ctx context.Context, request outbound.Request) (outbound.Answer, error)
}

// Applications finds the application behind a client_id.
type Applications struct {
	named map[string]Application
	fetch MetadataFetcher
	now   func() time.Time

	mu   sync.Mutex
	read map[string]readApplication
}

type readApplication struct {
	application Application
	until       time.Time
}

// NewApplications returns the applications of an installation: the ones it names, and through fetch every other one
// that publishes a document about itself.
func NewApplications(named []Application, fetch MetadataFetcher) *Applications {
	a := &Applications{named: map[string]Application{}, fetch: fetch, now: time.Now, read: map[string]readApplication{}}
	for _, application := range named {
		a.named[application.ClientID] = application
	}
	return a
}

// Known returns the application of clientID if finding it needs no call: named by the installation, or read a moment
// ago.
func (a *Applications) Known(clientID string) (Application, bool) {
	if application, ok := a.named[clientID]; ok {
		return application, true
	}
	a.mu.Lock()
	defer a.mu.Unlock()
	entry, ok := a.read[clientID]
	if !ok || !a.now().Before(entry.until) {
		return Application{}, false
	}
	return entry.application, true
}

// Find returns the application of clientID, ErrUnknownApplication if there is none.
func (a *Applications) Find(ctx context.Context, clientID string) (Application, error) {
	if application, ok := a.Known(clientID); ok {
		return application, nil
	}
	address, ok := metadataAddress(clientID)
	if !ok || a.fetch == nil {
		return Application{}, ErrUnknownApplication
	}
	answer, err := a.fetch.Get(ctx, outbound.Request{
		Purpose: outbound.PurposeApplication, URL: address, Accept: "application/json", Limit: maxMetadataBytes,
		// The host of the address vouches for the application; a redirect would let another one speak for it.
		NoRedirects: true,
	})
	if err != nil {
		// The outbound client has logged the host and the result.
		return Application{}, ErrUnknownApplication
	}
	application, ok := parseMetadata(clientID, address, answer)
	if !ok {
		return Application{}, ErrUnknownApplication
	}
	a.keep(application)
	return application, nil
}

func (a *Applications) keep(application Application) {
	a.mu.Lock()
	defer a.mu.Unlock()
	now := a.now()
	if len(a.read) >= maxMetadataEntries {
		for clientID, entry := range a.read {
			if !now.Before(entry.until) {
				delete(a.read, clientID)
			}
		}
		if len(a.read) >= maxMetadataEntries {
			clear(a.read)
		}
	}
	a.read[application.ClientID] = readApplication{application: application, until: now.Add(metadataLifetime)}
}

// metadataAddress returns clientID as the address of a document: https, with a path, without credentials, fragment
// or dot segments, in ASCII, so that the host a person reads is the host that is asked.
func metadataAddress(clientID string) (*url.URL, bool) {
	if len(clientID) > maxClientIDLength || !visibleASCII(clientID) {
		return nil, false
	}
	address, err := url.Parse(clientID)
	if err != nil || address.Scheme != "https" || address.Hostname() == "" || address.User != nil || address.Opaque != "" ||
		strings.Contains(clientID, "#") || address.Path == "" || address.Path == "/" {
		return nil, false
	}
	for segment := range strings.SplitSeq(address.Path, "/") {
		if segment == "." || segment == ".." {
			return nil, false
		}
	}
	return address, true
}

// applicationMetadata is what counts of an application's document; whatever else it says is left alone.
type applicationMetadata struct {
	ClientID     string   `json:"client_id"`
	Name         string   `json:"client_name"`
	RedirectURIs []string `json:"redirect_uris"`
}

func parseMetadata(clientID string, address *url.URL, answer outbound.Answer) (Application, bool) {
	if answer.MediaType != "application/json" && !strings.HasSuffix(answer.MediaType, "+json") {
		return Application{}, false
	}
	var document applicationMetadata
	if err := json.Unmarshal(answer.Body, &document); err != nil || document.ClientID != clientID {
		return Application{}, false
	}
	application := Application{ClientID: clientID, Name: applicationName(document.Name), Host: strings.ToLower(address.Host)}
	if application.Name == "" {
		application.Name = application.Host
	}
	for _, uri := range document.RedirectURIs {
		if _, ok := returnAddress(uri); ok {
			application.RedirectURIs = append(application.RedirectURIs, uri)
		}
	}
	return application, len(application.RedirectURIs) > 0
}

// applicationName is the name of an application as it may be shown, shortened to maxApplicationName characters.
func applicationName(name string) string {
	name = validate.Shown(name)
	if utf8.RuneCountInString(name) > maxApplicationName {
		// A cut can fall into a character made of several parts: what is left of it goes as well.
		name = validate.Shown(string([]rune(name)[:maxApplicationName]))
	}
	return name
}

func visibleASCII(value string) bool {
	for i := range len(value) {
		if value[i] <= ' ' || value[i] > '~' {
			return false
		}
	}
	return value != ""
}

// returnAddress parses the address a browser goes back to: https, or http on the person's own computer.
func returnAddress(value string) (*url.URL, bool) {
	if len(value) > maxRedirectURILength || !visibleASCII(value) {
		return nil, false
	}
	address, err := url.Parse(value)
	if err != nil || address.Hostname() == "" || address.User != nil || address.Opaque != "" || strings.Contains(value, "#") {
		return nil, false
	}
	// The page shows the host for the person to judge: nothing but letters, digits, dots and hyphens. config.MCP has the
	// same rule for the applications of the installation.
	if strings.ContainsFunc(address.Hostname(), func(r rune) bool {
		return (r < 'a' || r > 'z') && (r < 'A' || r > 'Z') && (r < '0' || r > '9') && r != '.' && r != '-'
	}) {
		return nil, false
	}
	switch address.Scheme {
	case "https":
		return address, true
	case "http":
		return address, loopback(address)
	}
	return nil, false
}

// loopback reports whether an address leads to the computer of the browser itself, by one of the two names in use.
func loopback(address *url.URL) bool {
	return address.Hostname() == "localhost" || address.Hostname() == "127.0.0.1"
}

// Returns checks the address the browser should go back to against the ones of the application, character by
// character. Only the port of an address on the person's own computer is free (RFC 8252, 7.3): a program there takes
// whatever port is free when it starts, and documents name none.
func (a Application) Returns(value string) (*url.URL, error) {
	address, ok := returnAddress(value)
	if !ok {
		return nil, ErrReturnAddress
	}
	if slices.Contains(a.RedirectURIs, value) {
		return address, nil
	}
	if address.Scheme == "http" && loopback(address) {
		for _, listed := range a.RedirectURIs {
			known, ok := returnAddress(listed)
			if ok && known.Scheme == "http" && known.Hostname() == address.Hostname() &&
				known.EscapedPath() == address.EscapedPath() && known.RawQuery == address.RawQuery {
				return address, nil
			}
		}
	}
	return nil, ErrReturnAddress
}
