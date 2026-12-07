package storage

import (
	"net/url"
	"strings"
	"testing"
	"time"
)

// The example of the S3 documentation ("Authenticating Requests: Using Query Parameters"): the same input
// must give the same signature.
func TestASignedAddressMatchesTheExampleOfTheS3Documentation(t *testing.T) {
	creds := credentials{
		accessKey: "AKIAIOSFODNN7EXAMPLE",
		secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
		region:    "us-east-1",
	}
	base := &url.URL{Scheme: "https", Host: "examplebucket.s3.amazonaws.com"}
	at := time.Date(2013, 5, 24, 0, 0, 0, 0, time.UTC)

	got := presign(creds, "GET", base, "/test.txt", nil, nil, at, 24*time.Hour)

	want := "https://examplebucket.s3.amazonaws.com/test.txt" +
		"?X-Amz-Algorithm=AWS4-HMAC-SHA256" +
		"&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request" +
		"&X-Amz-Date=20130524T000000Z" +
		"&X-Amz-Expires=86400" +
		"&X-Amz-SignedHeaders=host" +
		"&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404"
	if got != want {
		t.Errorf("presign:\n got %s\nwant %s", got, want)
	}
}

func TestWhatASignatureCoversIsEncodedTheWayS3ReadsIt(t *testing.T) {
	for value, want := range map[string]string{
		"plain-._~09AZaz":  "plain-._~09AZaz",
		"a b+c":            "a%20b%2Bc",
		"Übersicht.pdf":    "%C3%9Cbersicht.pdf",
		`inline; name="x"`: "inline%3B%20name%3D%22x%22",
		"a/b":              "a%2Fb",
	} {
		if got := uriEncode(value, false); got != want {
			t.Errorf("uriEncode(%q) = %q, want %q", value, got, want)
		}
	}
	if got := uriEncode("/bucket/spaces/a b", true); got != "/bucket/spaces/a%20b" {
		t.Errorf("a path keeps its separators: got %q", got)
	}
}

func testStore(now time.Time) *Store {
	store := New(Config{
		Endpoint:  &url.URL{Scheme: "http", Host: "store.internal:9000"},
		PublicURL: &url.URL{Scheme: "https", Host: "files.example.com"},
		Region:    "us-east-1",
		Bucket:    "nacho",
		AccessKey: "key",
		SecretKey: "secret",
	})
	store.now = func() time.Time { return now }
	return store
}

func TestAnUploadIsSignedForTheBrowserWithItsSizeAFixedTypeAndForANewObjectOnly(t *testing.T) {
	now := time.Date(2026, 12, 6, 10, 7, 30, 0, time.UTC)
	upload := testStore(now).UploadURL("spaces/s/abc", 1234)

	address, err := url.Parse(upload.URL)
	if err != nil {
		t.Fatal(err)
	}
	if address.Scheme != "https" || address.Host != "files.example.com" || address.Path != "/nacho/spaces/s/abc" {
		t.Errorf("the address leads to %s://%s%s, want the public host and the object", address.Scheme, address.Host, address.Path)
	}
	if got := address.Query().Get("X-Amz-SignedHeaders"); got != "content-length;content-type;host;if-none-match" {
		t.Errorf("signed headers = %q: size, type and the condition of a new object must be part of the signature", got)
	}
	if upload.Headers["Content-Type"] != UploadContentType || upload.Headers["If-None-Match"] != "*" {
		t.Errorf("headers = %v, want the fixed content type and If-None-Match: *", upload.Headers)
	}
	if !upload.ExpiresAt.Equal(now.Add(UploadValidity)) {
		t.Errorf("expires at %s, want %s", upload.ExpiresAt, now.Add(UploadValidity))
	}
	other := testStore(now).UploadURL("spaces/s/abc", 1235)
	if other.URL == upload.URL {
		t.Error("another size gives the same address: the size is not signed")
	}
}

func TestADownloadKeepsItsAddressForAWhileAndSaysHowItIsHandedOut(t *testing.T) {
	first := testStore(time.Date(2026, 12, 6, 10, 1, 0, 0, time.UTC))
	later := testStore(time.Date(2026, 12, 6, 10, 14, 59, 0, time.UTC))
	next := testStore(time.Date(2026, 12, 6, 10, 15, 0, 0, time.UTC))
	as := Download{Name: "Bericht März.pdf", ContentType: "application/octet-stream"}

	address := first.DownloadURL("spaces/s/abc", as)
	if later.DownloadURL("spaces/s/abc", as) != address {
		t.Error("the address changed within a quarter of an hour: a browser could not keep what it loaded")
	}
	if next.DownloadURL("spaces/s/abc", as) == address {
		t.Error("the address never changes: it must run out")
	}
	parsed, err := url.Parse(address)
	if err != nil {
		t.Fatal(err)
	}
	query := parsed.Query()
	if got := query.Get("X-Amz-Date"); got != "20261206T100000Z" {
		t.Errorf("signed at %s, want the start of the quarter", got)
	}
	if got := query.Get("X-Amz-Expires"); got != "1800" {
		t.Errorf("valid for %s s, want two quarters", got)
	}
	if got := query.Get("response-content-type"); got != "application/octet-stream" {
		t.Errorf("content type = %q", got)
	}
	disposition := query.Get("response-content-disposition")
	if !strings.HasPrefix(disposition, "attachment;") || !strings.Contains(disposition, "filename*=utf-8''Bericht%20M%C3%A4rz.pdf") {
		t.Errorf("disposition = %q, want a download under the name of the file", disposition)
	}
	inline := first.DownloadURL("spaces/s/abc", Download{Name: "a.png", ContentType: "image/png", Inline: true})
	if !strings.Contains(inline, "response-content-disposition=inline") {
		t.Errorf("an image is shown in place: %s", inline)
	}
}

func TestANameForADownloadCarriesNoPathAndNoControlCharacters(t *testing.T) {
	for name, want := range map[string]string{
		"report.pdf":         "report.pdf",
		"../../etc/passwd":   "....etcpasswd",
		"a\r\nb.txt":         "ab.txt",
		`C:\Users\x\doc.txt`: "C:Usersxdoc.txt",
		"  spaced  ":         "spaced",
	} {
		if got := SafeName(name); got != want {
			t.Errorf("SafeName(%q) = %q, want %q", name, got, want)
		}
	}
}
