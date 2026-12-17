package ops

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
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

// An address that answers outside the 2xx range fails the test, and the ones after it are not asked.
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
	err := Probe(context.Background(), server.Client(), []string{server.URL + "/readyz", server.URL + "/later"}, &out)
	if err == nil || !strings.Contains(err.Error(), "status 503") || !strings.Contains(err.Error(), "/readyz") {
		t.Errorf("error %v, want status 503 for /readyz", err)
	}
	if len(asked) != 1 || out.Len() != 0 {
		t.Errorf("asked %v and wrote %q; want only /readyz and nothing written", asked, out.String())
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
		"nothing listening":  {closed.URL + "/readyz"},
		"redirect to a 404":  {redirect.URL + "/start"},
		"no address":         nil,
		"not http":           {"ftp://files.nacho.example/"},
		"no host":            {"http:///readyz"},
		"not an address":     {"::"},
		"credentials hidden": {"http://user:secret@" + strings.TrimPrefix(closed.URL, "http://") + "/"},
	}
	for name, addresses := range cases {
		t.Run(name, func(t *testing.T) {
			err := Probe(context.Background(), http.DefaultClient, addresses, &bytes.Buffer{})
			if err == nil {
				t.Fatal("Probe passed")
			}
			if strings.Contains(err.Error(), "secret") {
				t.Errorf("error %q shows the password of the address", err)
			}
		})
	}
}
