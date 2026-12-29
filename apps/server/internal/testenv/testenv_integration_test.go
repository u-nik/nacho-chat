//go:build integration

package testenv

import (
	"net/http"
	"net/http/httptest"
	"net/http/httptrace"
	"testing"
	"time"
)

// The tests of a package run at the same time and share the connections of http.DefaultClient: a test that ends and
// closes its server fails no request of another one.
func TestTheEndOfAServerFailsNoRequestOfAnotherTest(t *testing.T) {
	t.Parallel()
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusNoContent) }))
	t.Cleanup(server.Close)
	ctx := httptrace.WithClientTrace(t.Context(), &httptrace.ClientTrace{
		// The answer has arrived and its connection is idle, but whoever asked does not have it yet.
		PutIdleConn: func(error) {
			httptest.NewServer(http.NotFoundHandler()).Close()
			// Time for the request to notice that its connection is gone.
			time.Sleep(time.Millisecond)
		},
	})
	for range 20 {
		request, err := http.NewRequestWithContext(ctx, http.MethodGet, server.URL, nil)
		if err != nil {
			t.Fatal(err)
		}
		response, err := http.DefaultClient.Do(request)
		if err != nil {
			t.Fatal(err)
		}
		_ = response.Body.Close()
	}
}
