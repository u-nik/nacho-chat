// Package storage is the one place that talks to the object store, an S3 service. It needs a handful of
// operations on one bucket, and every one of them is a request with a signed address (signature version 4 in
// the query): the ones browsers are handed for an upload or a download, and the ones this process sends
// itself. Nothing here is specific to one S3 server (docs/specification.md 5.10, 6).
package storage

import (
	"bytes"
	"context"
	"crypto/md5" //nolint:gosec // S3 asks for the MD5 of a bucket configuration as a transport checksum.
	"encoding/base64"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

const (
	// UploadValidity is how long a browser may take to start the upload it announced.
	UploadValidity = 15 * time.Minute
	// downloadWindow rounds the time a download address is signed at, so that the same file has the same
	// address for a while and a browser can keep what it has loaded. An address works for one to two windows.
	downloadWindow = 15 * time.Minute
	// requestTimeout bounds the requests this process sends itself, apart from reading a whole object.
	requestTimeout = 20 * time.Second
	// UploadContentType is the type every upload is stored with. What a file is shown as is decided when
	// it is handed out, never by what the uploading browser claimed.
	UploadContentType = "application/octet-stream"
	// listPage is how many keys one request for the keys under a prefix returns at most.
	listPage = 1000
)

// ErrNotFound means the object store has nothing under the key.
var ErrNotFound = errors.New("storage: object does not exist")

// ErrExists means something lies under the key already, and Create leaves it as it is.
var ErrExists = errors.New("storage: object exists already")

// Error is a refusal of the object store. Its message stays out: it may name keys.
type Error struct {
	Operation string
	Status    int
	Code      string
}

func (e *Error) Error() string {
	return fmt.Sprintf("storage: %s: status %d %s", e.Operation, e.Status, e.Code)
}

// Config says where the bucket is. Endpoint is how this process reaches the object store, PublicURL how
// browsers do; both address the bucket by path.
type Config struct {
	Endpoint  *url.URL
	PublicURL *url.URL
	Region    string
	Bucket    string
	AccessKey string
	SecretKey string
}

type Store struct {
	cfg    Config
	client *http.Client
	now    func() time.Time
}

func New(cfg Config) *Store {
	return &Store{cfg: cfg, client: &http.Client{}, now: time.Now}
}

// PublicOrigin is the origin under which browsers reach the object store.
func (s *Store) PublicOrigin() string {
	return s.cfg.PublicURL.Scheme + "://" + s.cfg.PublicURL.Host
}

func (s *Store) credentials() credentials {
	return credentials{accessKey: s.cfg.AccessKey, secretKey: s.cfg.SecretKey, region: s.cfg.Region}
}

func (s *Store) objectPath(key string) string {
	return "/" + s.cfg.Bucket + "/" + key
}

func (s *Store) bucketPath() string {
	return "/" + s.cfg.Bucket
}

// Upload is what a browser needs to put one object in place: the address and the headers its request
// must carry, exactly as given.
type Upload struct {
	URL       string
	Headers   map[string]string
	ExpiresAt time.Time
}

// UploadURL signs the upload of exactly one object of exactly this size. The size is part of the
// signature: a request with another body is refused by the object store. So is the condition that nothing
// lies under the key yet (If-None-Match: *): the address takes one PUT, and once that has arrived, the
// object can no longer be replaced by other bytes of the same size (docs/specification.md 5.10).
func (s *Store) UploadURL(key string, size int64) Upload {
	at := s.now().UTC()
	signed := map[string]string{
		"content-length": strconv.FormatInt(size, 10),
		"content-type":   UploadContentType,
		"if-none-match":  "*",
	}
	return Upload{
		URL:       presign(s.credentials(), http.MethodPut, s.cfg.PublicURL, s.objectPath(key), nil, signed, at, UploadValidity),
		Headers:   map[string]string{"Content-Type": UploadContentType, "If-None-Match": "*"},
		ExpiresAt: at.Add(UploadValidity),
	}
}

// Download says as what an object is handed out. The object store answers with exactly this type and
// disposition, whatever the object was stored with.
type Download struct {
	// Name is the file name a browser saves under.
	Name string
	// ContentType is the type of the response.
	ContentType string
	// Inline shows the object in the browser instead of saving it: for harmless image formats only.
	Inline bool
}

// DownloadURL signs the download of one object. The address works for at least a quarter of an hour.
func (s *Store) DownloadURL(key string, as Download) string {
	disposition := "attachment"
	if as.Inline {
		disposition = "inline"
	}
	query := url.Values{
		"response-content-type":        {as.ContentType},
		"response-content-disposition": {mime.FormatMediaType(disposition, map[string]string{"filename": as.Name})},
		"response-cache-control":       {"private, max-age=" + strconv.Itoa(int(downloadWindow.Seconds()))},
	}
	at := s.now().UTC().Truncate(downloadWindow)
	return presign(s.credentials(), http.MethodGet, s.cfg.PublicURL, s.objectPath(key), query, nil, at, 2*downloadWindow)
}

// send performs a request of this process against the object store. The caller closes the body.
func (s *Store) send(ctx context.Context, operation, method, path string, query url.Values, header map[string]string, body []byte) (*http.Response, error) {
	signed := map[string]string{}
	if contentType, ok := header["Content-Type"]; ok {
		signed["content-type"] = contentType
	}
	if condition, ok := header["If-None-Match"]; ok {
		signed["if-none-match"] = condition
	}
	// Every x-amz- header of a request is signed (AWS Signature Version 4).
	if source, ok := header["X-Amz-Copy-Source"]; ok {
		signed["x-amz-copy-source"] = source
	}
	target := presign(s.credentials(), method, s.cfg.Endpoint, path, query, signed, s.now().UTC(), time.Minute)
	var payload io.Reader
	if body != nil {
		payload = bytes.NewReader(body)
	}
	request, err := http.NewRequestWithContext(ctx, method, target, payload)
	if err != nil {
		return nil, fmt.Errorf("storage: %s: %w", operation, err)
	}
	for name, value := range header {
		request.Header.Set(name, value)
	}
	response, err := s.client.Do(request)
	if err != nil {
		// The error of the HTTP client quotes the address, and the address carries the signature.
		var failed *url.Error
		if errors.As(err, &failed) {
			err = failed.Err
		}
		return nil, fmt.Errorf("storage: %s: %w", operation, err)
	}
	if response.StatusCode < 300 {
		return response, nil
	}
	defer func() { _ = response.Body.Close() }()
	if response.StatusCode == http.StatusNotFound {
		return nil, ErrNotFound
	}
	if response.StatusCode == http.StatusPreconditionFailed && header["If-None-Match"] == "*" {
		return nil, ErrExists
	}
	var refusal struct {
		Code string `xml:"Code"`
	}
	raw, _ := io.ReadAll(io.LimitReader(response.Body, 4096))
	_ = xml.Unmarshal(raw, &refusal)
	return nil, &Error{Operation: operation, Status: response.StatusCode, Code: refusal.Code}
}

// do is send for requests whose answer is small: it bounds the time and reads the body.
func (s *Store) do(ctx context.Context, operation, method, path string, query url.Values, header map[string]string, body []byte) ([]byte, http.Header, error) {
	ctx, cancel := context.WithTimeout(ctx, requestTimeout)
	defer cancel()
	response, err := s.send(ctx, operation, method, path, query, header, body)
	if err != nil {
		return nil, nil, err
	}
	defer func() { _ = response.Body.Close() }()
	raw, err := io.ReadAll(io.LimitReader(response.Body, 1<<20))
	if err != nil {
		return nil, nil, fmt.Errorf("storage: %s: %w", operation, err)
	}
	return raw, response.Header, nil
}

// Size returns how many bytes lie under the key, ErrNotFound if none do.
func (s *Store) Size(ctx context.Context, key string) (int64, error) {
	_, header, err := s.do(ctx, "stat object", http.MethodHead, s.objectPath(key), nil, nil, nil)
	if err != nil {
		return 0, err
	}
	size, err := strconv.ParseInt(header.Get("Content-Length"), 10, 64)
	if err != nil {
		return 0, &Error{Operation: "stat object", Status: http.StatusOK, Code: "no content length"}
	}
	return size, nil
}

// Head returns the first bytes of an object, at most n.
func (s *Store) Head(ctx context.Context, key string, n int) ([]byte, error) {
	header := map[string]string{"Range": "bytes=0-" + strconv.Itoa(n-1)}
	raw, _, err := s.do(ctx, "read start of object", http.MethodGet, s.objectPath(key), nil, header, nil)
	if err != nil {
		return nil, err
	}
	return raw[:min(len(raw), n)], nil
}

// MaxRange is how many bytes one Range returns at most.
const MaxRange = 1 << 20

// Range returns n bytes of an object from offset on, at most MaxRange, and fewer only where the object ends.
func (s *Store) Range(ctx context.Context, key string, offset int64, n int) ([]byte, error) {
	n = min(n, MaxRange)
	header := map[string]string{"Range": "bytes=" + strconv.FormatInt(offset, 10) + "-" + strconv.FormatInt(offset+int64(n)-1, 10)}
	raw, answered, err := s.do(ctx, "read part of object", http.MethodGet, s.objectPath(key), nil, header, nil)
	if err != nil {
		return nil, err
	}
	// A store that ignores the range answers with the start of the object, which is something else.
	if offset > 0 && !strings.HasPrefix(answered.Get("Content-Range"), "bytes "+strconv.FormatInt(offset, 10)+"-") {
		return nil, &Error{Operation: "read part of object", Status: http.StatusOK, Code: "no range"}
	}
	return raw[:min(len(raw), n)], nil
}

// Open returns an object as a stream. The caller closes it; ctx bounds the whole reading.
func (s *Store) Open(ctx context.Context, key string) (io.ReadCloser, error) {
	response, err := s.send(ctx, "read object", http.MethodGet, s.objectPath(key), nil, nil, nil)
	if err != nil {
		return nil, err
	}
	return response.Body, nil
}

// Put stores an object this process made itself, such as a preview image.
func (s *Store) Put(ctx context.Context, key, contentType string, data []byte) error {
	_, _, err := s.do(ctx, "store object", http.MethodPut, s.objectPath(key), nil, map[string]string{"Content-Type": contentType}, data)
	return err
}

// Create stores an object under a key nothing lies under yet; otherwise it returns ErrExists and leaves what
// is there (If-None-Match: *).
func (s *Store) Create(ctx context.Context, key, contentType string, data []byte) error {
	header := map[string]string{"Content-Type": contentType, "If-None-Match": "*"}
	_, _, err := s.do(ctx, "create object", http.MethodPut, s.objectPath(key), nil, header, data)
	return err
}

// Copy puts a copy of the object under from under the key to, inside the object store: a file of a message that
// another Space keeps a copy of (docs/specification.md 5.14). Objects are never overwritten: to is a new key the
// caller has drawn, as for every upload. The condition of Create is not sent, because not every store takes it on
// a copy.
func (s *Store) Copy(ctx context.Context, from, to string) error {
	header := map[string]string{"X-Amz-Copy-Source": s.objectPath(from)}
	raw, _, err := s.do(ctx, "copy object", http.MethodPut, s.objectPath(to), nil, header, nil)
	if err != nil {
		return err
	}
	// A copy that fails once the store has begun to answer still says 200, with an error in its body.
	var refusal struct {
		XMLName xml.Name
		Code    string `xml:"Code"`
	}
	if xml.Unmarshal(raw, &refusal) == nil && refusal.XMLName.Local == "Error" {
		return &Error{Operation: "copy object", Status: http.StatusOK, Code: refusal.Code}
	}
	return nil
}

// Delete removes an object for good. Removing what is not there is no error.
func (s *Store) Delete(ctx context.Context, key string) error {
	_, _, err := s.do(ctx, "delete object", http.MethodDelete, s.objectPath(key), nil, nil, nil)
	if errors.Is(err, ErrNotFound) {
		return nil
	}
	return err
}

// List returns keys that start with prefix, at most a page, and whether there are more. Removing the
// returned keys and asking again walks through all of them.
func (s *Store) List(ctx context.Context, prefix string) (keys []string, more bool, err error) {
	return s.ListAfter(ctx, prefix, "")
}

// ListAfter is List from the first key after the given one on, in the order of the keys: asking again after
// the last key of a page walks through all of them without removing any.
func (s *Store) ListAfter(ctx context.Context, prefix, after string) (keys []string, more bool, err error) {
	query := url.Values{"list-type": {"2"}, "prefix": {prefix}, "max-keys": {strconv.Itoa(listPage)}}
	if after != "" {
		query.Set("start-after", after)
	}
	raw, _, err := s.do(ctx, "list objects", http.MethodGet, s.bucketPath(), query, nil, nil)
	if err != nil {
		return nil, false, err
	}
	var listing struct {
		IsTruncated bool `xml:"IsTruncated"`
		Contents    []struct {
			Key string `xml:"Key"`
		} `xml:"Contents"`
	}
	if err := xml.Unmarshal(raw, &listing); err != nil {
		return nil, false, fmt.Errorf("storage: list objects: %w", err)
	}
	for _, entry := range listing.Contents {
		keys = append(keys, entry.Key)
	}
	return keys, listing.IsTruncated, nil
}

type corsRule struct {
	AllowedOrigin []string `xml:"AllowedOrigin"`
	AllowedMethod []string `xml:"AllowedMethod"`
	AllowedHeader []string `xml:"AllowedHeader"`
	MaxAgeSeconds int      `xml:"MaxAgeSeconds"`
}

type corsConfiguration struct {
	XMLName xml.Name   `xml:"http://s3.amazonaws.com/doc/2006-03-01/ CORSConfiguration"`
	Rules   []corsRule `xml:"CORSRule"`
}

// Prepare makes sure the bucket exists and lets pages of the given origins upload into it. It is for an
// object store the application runs itself; a bucket somebody else manages is set up there.
func (s *Store) Prepare(ctx context.Context, origins []string) error {
	_, _, err := s.do(ctx, "look up bucket", http.MethodHead, s.bucketPath(), nil, nil, nil)
	if errors.Is(err, ErrNotFound) {
		_, _, err = s.do(ctx, "create bucket", http.MethodPut, s.bucketPath(), nil, nil, nil)
		// Another pod was faster.
		var refused *Error
		if errors.As(err, &refused) && refused.Status == http.StatusConflict {
			err = nil
		}
	}
	if err != nil {
		return err
	}
	rules, err := xml.Marshal(corsConfiguration{Rules: []corsRule{{
		AllowedOrigin: origins,
		AllowedMethod: []string{http.MethodPut},
		AllowedHeader: []string{"content-type", "if-none-match"},
		MaxAgeSeconds: 3600,
	}}})
	if err != nil {
		return fmt.Errorf("storage: encode cors rules: %w", err)
	}
	sum := md5.Sum(rules) //nolint:gosec // see the import
	header := map[string]string{"Content-Type": "application/xml", "Content-MD5": base64.StdEncoding.EncodeToString(sum[:])}
	_, _, err = s.do(ctx, "set cors rules", http.MethodPut, s.bucketPath(), url.Values{"cors": {""}}, header, rules)
	return err
}

// SafeName turns the name of an upload into one a download can carry: no path, no control characters.
func SafeName(name string) string {
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f || r == '/' || r == '\\' {
			return -1
		}
		return r
	}, name)
	return strings.TrimSpace(name)
}
