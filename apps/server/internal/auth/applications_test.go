package auth

import (
	"context"
	"errors"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
)

// documents answers for the hosts of applications: what stands at an address, and how often it was asked.
type documents struct {
	at    map[string]string
	media string
	asked []outbound.Request
}

func (d *documents) Get(_ context.Context, request outbound.Request) (outbound.Answer, error) {
	d.asked = append(d.asked, request)
	body, ok := d.at[request.URL.String()]
	if !ok {
		return outbound.Answer{}, &outbound.StatusError{Status: 404}
	}
	media := d.media
	if media == "" {
		media = "application/json"
	}
	return outbound.Answer{Body: []byte(body), MediaType: media, URL: request.URL}, nil
}

const assistant = "https://assistant.example/oauth/client-metadata"

// The document of an application counts only as itself: JSON, naming the address it stands at, with a way back.
func TestAnApplicationIsWhatItsDocumentSays(t *testing.T) {
	for name, tc := range map[string]struct {
		document, media string
		want            Application
		unknown         bool
	}{
		"complete": {
			document: `{"client_id":"` + assistant + `","client_name":"Assistant","redirect_uris":["https://assistant.example/back"],"token_endpoint_auth_method":"none","logo_uri":"https://elsewhere.example/logo.png"}`,
			want:     Application{ClientID: assistant, Name: "Assistant", Host: "assistant.example", RedirectURIs: []string{"https://assistant.example/back"}},
		},
		"its own media type": {
			document: `{"client_id":"` + assistant + `","client_name":"Assistant","redirect_uris":["https://assistant.example/back"]}`,
			media:    "application/client-metadata+json",
			want:     Application{ClientID: assistant, Name: "Assistant", Host: "assistant.example", RedirectURIs: []string{"https://assistant.example/back"}},
		},
		"without a name": {
			document: `{"client_id":"` + assistant + `","redirect_uris":["https://assistant.example/back"]}`,
			want:     Application{ClientID: assistant, Name: "assistant.example", Host: "assistant.example", RedirectURIs: []string{"https://assistant.example/back"}},
		},
		"ways back that lead nowhere allowed": {
			document: `{"client_id":"` + assistant + `","client_name":"Assistant","redirect_uris":["assistant://back","http://assistant.example/back","http://[::1]/back","http://localhost/back"]}`,
			want:     Application{ClientID: assistant, Name: "Assistant", Host: "assistant.example", RedirectURIs: []string{"http://localhost/back"}},
		},
		"another address":    {document: `{"client_id":"https://assistant.example/other","redirect_uris":["https://assistant.example/back"]}`, unknown: true},
		"no address":         {document: `{"redirect_uris":["https://assistant.example/back"]}`, unknown: true},
		"no way back":        {document: `{"client_id":"` + assistant + `","redirect_uris":["assistant://back"]}`, unknown: true},
		"no JSON":            {document: `<html>`, unknown: true},
		"a page":             {document: `{"client_id":"` + assistant + `","redirect_uris":["https://assistant.example/back"]}`, media: "text/html", unknown: true},
		"nothing at address": {unknown: true},
	} {
		t.Run(name, func(t *testing.T) {
			fetch := &documents{at: map[string]string{}, media: tc.media}
			if tc.document != "" {
				fetch.at[assistant] = tc.document
			}
			got, err := NewApplications(nil, fetch).Find(context.Background(), assistant)
			if tc.unknown {
				if !errors.Is(err, ErrUnknownApplication) {
					t.Fatalf("Find = %+v, %v; want ErrUnknownApplication", got, err)
				}
				return
			}
			if err != nil {
				t.Fatal(err)
			}
			if got.ClientID != tc.want.ClientID || got.Name != tc.want.Name || got.Host != tc.want.Host || strings.Join(got.RedirectURIs, " ") != strings.Join(tc.want.RedirectURIs, " ") {
				t.Errorf("Find = %+v, want %+v", got, tc.want)
			}
			if request := fetch.asked[0]; !request.NoRedirects || request.Purpose != outbound.PurposeApplication || request.Limit != maxMetadataBytes || request.Cut {
				t.Errorf("asked with %+v", request)
			}
		})
	}
}

func TestTheNameOfAnApplicationIsShownOnOneLine(t *testing.T) {
	if got := applicationName("  Assist\u202eant\n<b>  "); strings.ContainsAny(got, "\n\u202e") || strings.TrimSpace(got) != got {
		t.Errorf("name %q", got)
	}
	if got := applicationName(strings.Repeat("ä", 200)); got != strings.Repeat("ä", maxApplicationName) {
		t.Errorf("a long name has %d characters", len([]rune(got)))
	}
}

// Whatever is no address of a document is never called.
func TestOnlyTheAddressOfADocumentIsCalled(t *testing.T) {
	fetch := &documents{}
	applications := NewApplications([]Application{{ClientID: "intranet-bot", Name: "Intranet", RedirectURIs: []string{"http://localhost/back"}}}, fetch)
	for _, clientID := range []string{
		"", "claude", "http://assistant.example/client", "https://assistant.example", "https://assistant.example/",
		"https://user@assistant.example/client", "https://user:word@assistant.example/client", "https://assistant.example/client#part",
		"https://assistant.example/a/../client", "https://assistant.example/./client", "https://assistant.example/%2e%2e/client",
		"https:assistant.example/client", "https:///client", "https://assistänt.example/client", "https://assistant.example/a b",
		"https://assistant.example/" + strings.Repeat("a", maxClientIDLength), "file:///etc/passwd", "ftp://assistant.example/client",
	} {
		if _, err := applications.Find(context.Background(), clientID); !errors.Is(err, ErrUnknownApplication) {
			t.Errorf("Find(%q) = %v", clientID, err)
		}
	}
	if len(fetch.asked) != 0 {
		t.Errorf("called %v", fetch.asked)
	}
	named, err := applications.Find(context.Background(), "intranet-bot")
	if err != nil || named.Name != "Intranet" || named.Host != "" {
		t.Errorf("the application of the installation: %+v, %v", named, err)
	}
	// An installation without a way out knows only the ones it names.
	if _, err := NewApplications(nil, nil).Find(context.Background(), assistant); !errors.Is(err, ErrUnknownApplication) {
		t.Errorf("without a way out: %v", err)
	}
}

func TestADocumentIsReadAgainAfterAWhile(t *testing.T) {
	fetch := &documents{at: map[string]string{assistant: `{"client_id":"` + assistant + `","client_name":"Assistant","redirect_uris":["https://assistant.example/back"]}`}}
	applications := NewApplications(nil, fetch)
	now := time.Now()
	applications.now = func() time.Time { return now }
	for range 3 {
		if _, err := applications.Find(context.Background(), assistant); err != nil {
			t.Fatal(err)
		}
	}
	if len(fetch.asked) != 1 {
		t.Errorf("read %d times within a moment", len(fetch.asked))
	}
	if _, known := applications.Known(assistant); !known {
		t.Error("not known right after it was read")
	}
	now = now.Add(metadataLifetime)
	if _, known := applications.Known(assistant); known {
		t.Error("still known after its time")
	}
	// Gone in the meantime: what was read before counts no longer.
	delete(fetch.at, assistant)
	if _, err := applications.Find(context.Background(), assistant); !errors.Is(err, ErrUnknownApplication) {
		t.Errorf("Find after the document went: %v", err)
	}
}

func TestAPodKeepsABoundedNumberOfDocuments(t *testing.T) {
	applications := NewApplications(nil, nil)
	for i := range maxMetadataEntries * 2 {
		applications.keep(Application{ClientID: "https://assistant.example/" + strings.Repeat("a", i+1)})
	}
	if len(applications.read) > maxMetadataEntries {
		t.Errorf("%d documents kept", len(applications.read))
	}
}

// The way back counts character by character; only the port of an address on the person's own computer is free.
func TestTheWayBackIsOneOfTheApplication(t *testing.T) {
	application := Application{RedirectURIs: []string{
		"https://assistant.example/back?from=nacho", "http://localhost/callback", "http://127.0.0.1:33418/",
	}}
	for value, want := range map[string]bool{
		"https://assistant.example/back?from=nacho":      true,
		"https://assistant.example/back":                 false,
		"https://assistant.example/back?from=nacho&x=1":  false,
		"https://assistant.example/back/?from=nacho":     false,
		"https://assistant.example:8443/back?from=nacho": false,
		"https://ASSISTANT.example/back?from=nacho":      false,
		"https://evil.example/back?from=nacho":           false,
		"https://assistant.example@evil.example/back":    false,
		"http://localhost/callback":                      true,
		"http://localhost:52011/callback":                true,
		"http://localhost:52011/other":                   false,
		"http://localhost:52011/callback?x=1":            false,
		"http://localhost:52011/callback#x":              false,
		"http://127.0.0.1:52011/callback":                false,
		"https://localhost:52011/callback":               false,
		"http://127.0.0.1:1/":                            true,
		"http://127.0.0.1.evil.example:1/":               false,
		"http://localhost.evil.example/callback":         false,
		"javascript:alert(1)":                            false,
		"":                                               false,
	} {
		if _, err := application.Returns(value); (err == nil) != want {
			t.Errorf("Returns(%q) = %v, want %v", value, err, want)
		}
	}
}

func TestTheWayBackAsThePageShowsIt(t *testing.T) {
	for uri, want := range map[string]struct {
		host   string
		device bool
	}{
		"https://Assistant.example:8443/back?x=1": {"assistant.example:8443", false},
		"http://localhost:52011/callback":         {"localhost:52011", true},
		"http://127.0.0.1/callback":               {"127.0.0.1", true},
	} {
		request := ConnectionRequest{RedirectURI: uri}
		if request.ReturnHost() != want.host || request.ReturnsToDevice() != want.device {
			t.Errorf("%s: %q, %v", uri, request.ReturnHost(), request.ReturnsToDevice())
		}
	}
	// No host the person could not judge, and none on their own computer but the two everybody uses.
	for _, uri := range []string{
		"https://a.example;x/", "https://a.example, https://b.example/", "https://*.example/", "https://a'b.example/",
		"http://127.0.0.2/callback", "http://[::1]/callback", "http://0.0.0.0/callback", "http://192.168.0.7/callback",
	} {
		if address, ok := returnAddress(uri); ok {
			t.Errorf("%q counts as %v", uri, address)
		}
	}
}

func TestMetadataAddressKeepsWhatWasAsked(t *testing.T) {
	address, ok := metadataAddress("https://assistant.example/client?version=2")
	if !ok || address.String() != "https://assistant.example/client?version=2" {
		t.Errorf("metadataAddress = %v, %v", address, ok)
	}
	if _, err := url.Parse(assistant); err != nil {
		t.Fatal(err)
	}
}
