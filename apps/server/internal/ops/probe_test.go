package ops

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

// helm test passes when every address answers in the 2xx range, and names each one.
func TestProbePassesWhenEveryAddressAnswers(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/readyz":
			w.WriteHeader(http.StatusNoContent)
		case "/realms/nacho/.well-known/openid-configuration":
			_, _ = w.Write([]byte(`{"issuer":"https://auth.nacho.example/realms/nacho"}`))
		default:
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	var out bytes.Buffer
	addresses := []string{server.URL + "/readyz", server.URL + "/realms/nacho/.well-known/openid-configuration"}
	if err := Probe(context.Background(), server.Client(), addresses, &out); err != nil {
		t.Fatalf("Probe: %v", err)
	}
	want := "ok " + server.URL + "/readyz 204\nok " + server.URL + "/realms/nacho/.well-known/openid-configuration 200\n"
	if out.String() != want {
		t.Errorf("output %q, want %q", out.String(), want)
	}
}

// An address that answers outside the 2xx range is asked again until the patience has run out; then it fails the
// test, and the ones after it are not asked.
func TestProbeFailsAtTheFirstAddressThatDoesNotAnswer(t *testing.T) {
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path)
		if r.URL.Path == "/readyz" {
			http.Error(w, "database unreachable", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	var out bytes.Buffer
	addresses := []string{server.URL + "/readyz", server.URL + "/later"}
	err := probe(context.Background(), server.Client(), addresses, &out, 100*time.Millisecond, 10*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "status 503") || !strings.Contains(err.Error(), "/readyz") {
		t.Errorf("error %v, want status 503 for /readyz", err)
	}
	if len(asked) < 2 || strings.Contains(strings.Join(asked, " "), "/later") {
		t.Errorf("asked %v; want /readyz more than once and never /later", asked)
	}
	if strings.Contains(out.String(), "ok ") || !strings.Contains(out.String(), "waiting for "+server.URL+"/readyz: status 503") {
		t.Errorf("wrote %q; want only that it waits for /readyz", out.String())
	}
}

// A new pod may get through the NetworkPolicies only seconds after it started: an address that answers on a later
// attempt passes.
func TestProbeAsksAgainUntilTheAddressAnswers(t *testing.T) {
	attempts := 0
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts++
		if attempts < 3 {
			http.Error(w, "not yet", http.StatusServiceUnavailable)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}))
	defer server.Close()

	var out bytes.Buffer
	err := probe(context.Background(), server.Client(), []string{server.URL + "/readyz"}, &out, 5*time.Second, 10*time.Millisecond)
	if err != nil {
		t.Fatalf("probe: %v", err)
	}
	if attempts != 3 || strings.Count(out.String(), "waiting for ") != 2 || !strings.HasSuffix(out.String(), "ok "+server.URL+"/readyz 204\n") {
		t.Errorf("%d attempts, wrote %q; want 3 attempts, two waits and then ok", attempts, out.String())
	}
}

// When the context ends, the probe stops waiting at once.
func TestProbeStopsWithTheContext(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	start := time.Now()
	err := probe(ctx, http.DefaultClient, []string{"http://127.0.0.1:9/readyz"}, &bytes.Buffer{}, time.Minute, time.Second)
	if err == nil || time.Since(start) > 5*time.Second {
		t.Errorf("error %v after %v; want an error at once", err, time.Since(start))
	}
}

// Nothing listening, a redirect to a failure and addresses that are none all fail.
func TestProbeFailsWithoutAnAnswer(t *testing.T) {
	closed := httptest.NewServer(http.NotFoundHandler())
	closed.Close()
	redirect := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/start" {
			http.Redirect(w, r, "/missing", http.StatusFound)
			return
		}
		http.NotFound(w, r)
	}))
	defer redirect.Close()

	cases := map[string][]string{
		"nothing listening":                  {closed.URL + "/readyz"},
		"redirect to a 404":                  {redirect.URL + "/start"},
		"no address":                         nil,
		"not http":                           {"ftp://files.nacho.example/"},
		"no host":                            {"http:///readyz"},
		"not an address":                     {"::"},
		"credentials hidden":                 {"http://user:secret@" + strings.TrimPrefix(closed.URL, "http://") + "/"},
		"credentials hidden, not http":       {"ftp://user:secret@files.nacho.example/"},
		"credentials hidden, not an address": {"http://user:secret@nacho.example/%zz"},
	}
	for name, addresses := range cases {
		t.Run(name, func(t *testing.T) {
			var out bytes.Buffer
			err := probe(context.Background(), http.DefaultClient, addresses, &out, 50*time.Millisecond, 10*time.Millisecond)
			if err == nil {
				t.Fatal("probe passed")
			}
			for _, login := range []string{"user", "secret"} {
				if strings.Contains(err.Error(), login) || strings.Contains(out.String(), login) {
					t.Errorf("error %q or output %q shows the login of the address", err, out.String())
				}
			}
		})
	}
}
