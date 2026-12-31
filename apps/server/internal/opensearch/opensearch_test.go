package opensearch

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"slices"
	"strings"
	"testing"
)

func clientOf(t *testing.T, answer http.HandlerFunc) *Client {
	t.Helper()
	server := httptest.NewServer(answer)
	t.Cleanup(server.Close)
	address, err := url.Parse(server.URL + "/behind")
	if err != nil {
		t.Fatal(err)
	}
	return New(Config{URL: address, User: "nacho", Password: "secret"})
}

func TestARequestSignsInAndKeepsItsPath(t *testing.T) {
	t.Parallel()
	client := clientOf(t, func(w http.ResponseWriter, r *http.Request) {
		user, password, _ := r.BasicAuth()
		body, _ := io.ReadAll(r.Body)
		if user != "nacho" || password != "secret" || r.URL.Path != "/behind/messages/_search" || r.URL.Query().Get("routing") != "a b" ||
			r.Header.Get("Content-Type") != "application/json" || string(body) != `{"size":1}` {
			t.Errorf("%s %s as %q with %q", r.Method, r.URL, user, body)
		}
		_, _ = io.WriteString(w, `{"took":3}`)
	})
	var answer struct{ Took int }
	if err := client.Do(t.Context(), http.MethodPost, "messages/_search", url.Values{"routing": {"a b"}}, map[string]int{"size": 1}, &answer); err != nil || answer.Took != 3 {
		t.Errorf("answer %+v, %v", answer, err)
	}
}

// What OpenSearch says no to it repeats, and an error of the network names the address: neither gets into an error, which
// ends in the log.
func TestAnErrorRepeatsNothing(t *testing.T) {
	t.Parallel()
	const reason = "failed to parse query [the words of somebody]"
	for name, tc := range map[string]struct {
		status  int
		body    string
		want    string
		missing bool
	}{
		"a refusal":              {400, `{"error":{"type":"parsing_exception","reason":"` + reason + `"},"status":400}`, "OpenSearch answered with status 400: parsing_exception", false},
		"no index":               {404, `{"error":{"type":"index_not_found_exception","reason":"` + reason + `"},"status":404}`, "OpenSearch answered with status 404: index_not_found_exception", true},
		"a text for an error":    {404, `{"error":"` + reason + `","status":404}`, "OpenSearch answered with status 404", true},
		"something else answers": {502, "<html>" + reason, "OpenSearch answered with status 502", false},
		"a redirect":             {302, "", "OpenSearch answered with status 302", false},
	} {
		client := clientOf(t, func(w http.ResponseWriter, r *http.Request) {
			if strings.HasPrefix(r.URL.Path, "/elsewhere") {
				t.Errorf("%s: the client follows with the password", name)
			}
			w.Header().Set("Location", "/elsewhere")
			w.WriteHeader(tc.status)
			_, _ = io.WriteString(w, tc.body)
		})
		err := client.Do(t.Context(), http.MethodGet, "messages", nil, nil, nil)
		if err == nil || err.Error() != tc.want || Missing(err) != tc.missing {
			t.Errorf("%s: %v (missing: %t), want %q", name, err, Missing(err), tc.want)
		}
	}
	gone := httptest.NewServer(nil)
	address, err := url.Parse(gone.URL + "/a-name-of-ours")
	if err != nil {
		t.Fatal(err)
	}
	gone.Close()
	if err := New(Config{URL: address}).Do(t.Context(), http.MethodGet, "messages", nil, nil, nil); err == nil || strings.Contains(err.Error(), "a-name-of-ours") {
		t.Errorf("nobody answers: %v", err)
	}
}

func TestActionsGoInAsManyRequestsAsTheirSizeAsksFor(t *testing.T) {
	t.Parallel()
	var requests, lines []string
	client := clientOf(t, func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		if r.URL.Path != "/behind/messages-write/_bulk" || r.URL.Query().Get("require_alias") != "true" || r.Header.Get("Content-Type") != "application/x-ndjson" {
			t.Errorf("%s %s of kind %s", r.Method, r.URL, r.Header.Get("Content-Type"))
		}
		requests = append(requests, string(body))
		var items []string
		for line := range strings.Lines(string(body)) {
			var operation map[string]actionLine
			if json.Unmarshal([]byte(line), &operation) != nil || len(operation) != 1 {
				continue
			}
			for kind, action := range operation {
				if kind != "index" && kind != "delete" {
					continue
				}
				lines = append(lines, strings.TrimSpace(line))
				items = append(items, map[string]string{
					"index":  `{"index":{"status":201}}`,
					"delete": `{"delete":{"status":409,"error":{"type":"version_conflict_engine_exception"}}}`,
				}[kind])
				_ = action
			}
		}
		_, _ = io.WriteString(w, `{"items":[`+strings.Join(items, ",")+`]}`)
	})
	large := map[string]string{"text": strings.Repeat("x", maxBulk/2)}
	results, err := client.Bulk(t.Context(), "messages-write", []Action{
		{ID: "a", Routing: "s", Version: 1, Document: large}, {ID: "b", Routing: "s", Version: 2}, {ID: "c", Routing: "s", Version: 3, Document: large}, {ID: "d", Routing: "s", Version: 4},
	})
	if err != nil {
		t.Fatal(err)
	}
	written, conflict := Result{Status: 201}, Result{Status: 409, Kind: "version_conflict_engine_exception"}
	if want := []Result{written, conflict, written, conflict}; !slices.Equal(results, want) {
		t.Errorf("results %+v, want %+v", results, want)
	}
	if len(requests) != 2 {
		t.Errorf("%d requests, want 2", len(requests))
	}
	if want := []string{
		`{"index":{"_id":"a","routing":"s","version":1,"version_type":"external_gte"}}`, `{"delete":{"_id":"b","routing":"s","version":2,"version_type":"external_gte"}}`,
		`{"index":{"_id":"c","routing":"s","version":3,"version_type":"external_gte"}}`, `{"delete":{"_id":"d","routing":"s","version":4,"version_type":"external_gte"}}`,
	}; !slices.Equal(lines, want) {
		t.Errorf("actions %q, want %q", lines, want)
	}
	if results, err := client.Bulk(t.Context(), "messages-write", nil); err != nil || len(results) != 0 || len(requests) != 2 {
		t.Errorf("nothing to do: %v, %v and %d requests", results, err, len(requests))
	}
}

// An answer for fewer actions than were sent cannot be told apart, so none of them counts as done.
func TestAnAnswerForSomeOfTheActionsIsNone(t *testing.T) {
	t.Parallel()
	client := clientOf(t, func(w http.ResponseWriter, _ *http.Request) {
		_, _ = io.WriteString(w, `{"items":[{"delete":{"status":200}}]}`)
	})
	if _, err := client.Bulk(t.Context(), "messages-write", []Action{{ID: "a"}, {ID: "b"}}); err == nil {
		t.Error("one answer for two actions passes for both")
	}
}
