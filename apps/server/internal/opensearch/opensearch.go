// Package opensearch talks to OpenSearch, the optional engine of the message search (docs/specification.md 5.11). It
// needs no library: the API speaks JSON over HTTP, and Nacho uses a handful of its calls. What is asked and what is
// written, internal/searchengine decides.
package opensearch

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"time"
)

const (
	// connectTimeout is how long an address may take to accept a connection: one that does not answer at all is told
	// from one that takes its time.
	connectTimeout = 2 * time.Second
	// idleConnections is how many connections a pod keeps for its next requests.
	idleConnections = 16
	maxAnswer       = 32 << 20
	// maxBulk is how large the body of one request of Bulk grows. OpenSearch takes up to 100 MB (http.max_content_length),
	// but holds all of it in memory.
	maxBulk = 4 << 20
	// bulkTimeout is how long one of these requests may take.
	bulkTimeout = 20 * time.Second
)

// Error is an answer of OpenSearch that says no. It carries the kind of the refusal, not its reason: that one repeats
// what was sent, and with it words of messages or of a search, which belong in no log.
type Error struct {
	Status int
	Kind   string
}

func (e *Error) Error() string {
	if e.Kind == "" {
		return fmt.Sprintf("OpenSearch answered with status %d", e.Status)
	}
	return fmt.Sprintf("OpenSearch answered with status %d: %s", e.Status, e.Kind)
}

// Missing reports whether err says that an index or an alias does not exist.
func Missing(err error) bool {
	var refusal *Error
	return errors.As(err, &refusal) && refusal.Status == http.StatusNotFound
}

// Config is where OpenSearch is, and as whom Nacho signs in there.
type Config struct {
	URL      *url.URL
	User     string
	Password string
}

// Client is one OpenSearch.
type Client struct {
	base     *url.URL
	user     string
	password string
	http     *http.Client
}

// New returns the client of cfg. It connects with the first request.
func New(cfg Config) *Client {
	return &Client{
		base: cfg.URL, user: cfg.User, password: cfg.Password,
		http: &http.Client{
			Transport: &http.Transport{
				Proxy:               http.ProxyFromEnvironment,
				DialContext:         (&net.Dialer{Timeout: connectTimeout}).DialContext,
				TLSHandshakeTimeout: connectTimeout,
				MaxIdleConnsPerHost: idleConnections,
				IdleConnTimeout:     time.Minute,
			},
			// The password goes to the address that was configured and nowhere else.
			CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
		},
	}
}

// Do makes a request. body becomes its JSON, nil for none; the answer is read into answer, nil to pass it over.
func (c *Client) Do(ctx context.Context, method, path string, query url.Values, body, answer any) error {
	var content io.Reader
	if body != nil {
		encoded, err := json.Marshal(body)
		if err != nil {
			return fmt.Errorf("encode request to OpenSearch: %w", err)
		}
		content = bytes.NewReader(encoded)
	}
	return c.send(ctx, method, path, query, "application/json", content, answer)
}

func (c *Client) send(ctx context.Context, method, path string, query url.Values, kind string, content io.Reader, answer any) error {
	address := c.base.JoinPath(path)
	address.RawQuery = query.Encode()
	request, err := http.NewRequestWithContext(ctx, method, address.String(), content)
	if err != nil {
		return fmt.Errorf("request to OpenSearch: %w", err)
	}
	if content != nil {
		request.Header.Set("Content-Type", kind)
	}
	if c.user != "" {
		request.SetBasicAuth(c.user, c.password)
	}
	response, err := c.http.Do(request)
	if err != nil {
		return withoutAddress(err)
	}
	defer func() {
		// What is left unread would cost the connection.
		_, _ = io.CopyN(io.Discard, response.Body, 1<<16)
		_ = response.Body.Close()
	}()
	if response.StatusCode < 200 || response.StatusCode > 299 {
		return refusalOf(response)
	}
	if answer == nil {
		return nil
	}
	if err := json.NewDecoder(io.LimitReader(response.Body, maxAnswer)).Decode(answer); err != nil {
		return fmt.Errorf("read answer of OpenSearch: %w", err)
	}
	return nil
}

// withoutAddress takes the address out of an error of net/http: a configured one may carry a name that is nobody's
// business, and the log says which service it was anyway.
func withoutAddress(err error) error {
	var outer *url.Error
	if errors.As(err, &outer) {
		err = outer.Err
	}
	return fmt.Errorf("reach OpenSearch: %w", err)
}

func refusalOf(response *http.Response) error {
	refusal := &Error{Status: response.StatusCode}
	// The kind stands under error.type, except where the answer comes from something in front of OpenSearch, or is one
	// of the few whose error is a text.
	var answer struct {
		Error json.RawMessage `json:"error"`
	}
	if json.NewDecoder(io.LimitReader(response.Body, maxAnswer)).Decode(&answer) == nil {
		var detail struct {
			Type string `json:"type"`
		}
		if json.Unmarshal(answer.Error, &detail) == nil {
			refusal.Kind = detail.Type
		}
	}
	return refusal
}

// Action is one line of a bulk request: a document is written, or removed.
type Action struct {
	ID      string
	Routing string
	// Version is that of the document, given from outside: an action with a lower one than the index has is refused with
	// 409, so whatever comes too late changes nothing.
	Version int64
	// Document is nil to remove the document.
	Document any
}

type actionLine struct {
	ID          string `json:"_id"`
	Routing     string `json:"routing"`
	Version     int64  `json:"version"`
	VersionType string `json:"version_type"`
}

// Result is what became of an action.
type Result struct {
	Status int
	// Kind is that of the refusal, as in Error.
	Kind string
}

// Bulk carries out actions on the index behind alias, in as many requests as their size asks for, and returns what
// became of each, in their order. It writes to an alias only: OpenSearch would create an index that does not exist, with
// a layout of its own making.
func (c *Client) Bulk(ctx context.Context, alias string, actions []Action) ([]Result, error) {
	results := make([]Result, 0, len(actions))
	var body bytes.Buffer
	lines := json.NewEncoder(&body)
	waiting := 0
	flush := func() error {
		if waiting == 0 {
			return nil
		}
		answered, err := c.bulk(ctx, alias, body.Bytes(), waiting)
		if err != nil {
			return err
		}
		results = append(results, answered...)
		body.Reset()
		waiting = 0
		return nil
	}
	for _, action := range actions {
		line := actionLine{ID: action.ID, Routing: action.Routing, Version: action.Version, VersionType: "external_gte"}
		operation := map[string]actionLine{"delete": line}
		if action.Document != nil {
			operation = map[string]actionLine{"index": line}
		}
		if err := lines.Encode(operation); err != nil {
			return nil, fmt.Errorf("encode action: %w", err)
		}
		if action.Document != nil {
			if err := lines.Encode(action.Document); err != nil {
				return nil, fmt.Errorf("encode document: %w", err)
			}
		}
		waiting++
		if body.Len() >= maxBulk {
			if err := flush(); err != nil {
				return nil, err
			}
		}
	}
	if err := flush(); err != nil {
		return nil, err
	}
	return results, nil
}

func (c *Client) bulk(ctx context.Context, alias string, body []byte, actions int) ([]Result, error) {
	ctx, cancel := context.WithTimeout(ctx, bulkTimeout)
	defer cancel()
	var answer struct {
		Items []map[string]struct {
			Status int `json:"status"`
			Error  struct {
				Type string `json:"type"`
			} `json:"error"`
		} `json:"items"`
	}
	query := url.Values{"require_alias": {"true"}, "filter_path": {"items.*.status,items.*.error.type"}}
	if err := c.send(ctx, http.MethodPost, alias+"/_bulk", query, "application/x-ndjson", bytes.NewReader(body), &answer); err != nil {
		return nil, err
	}
	if len(answer.Items) != actions {
		return nil, fmt.Errorf("OpenSearch answered %d of %d actions", len(answer.Items), actions)
	}
	results := make([]Result, 0, actions)
	for _, item := range answer.Items {
		for _, result := range item {
			results = append(results, Result{Status: result.Status, Kind: result.Error.Type})
		}
	}
	if len(results) != actions {
		return nil, errors.New("OpenSearch answered an action with nothing or with several results")
	}
	return results, nil
}
