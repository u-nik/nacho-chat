package ops

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// A role that does not meet its check is not ready, before the database is even asked.
func TestARoleIsNotReadyWhileItsCheckFails(t *testing.T) {
	check := func() error { return errors.New("files of the web client are not in the object store yet") }
	server := Server(context.Background(), "127.0.0.1:0", NewRegistry(), nil, check)
	response := httptest.NewRecorder()
	server.Handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), "web client") {
		t.Errorf("status %d, body %q; want 503 with the reason", response.Code, response.Body.String())
	}

	stopping, cancel := context.WithCancel(context.Background())
	cancel()
	server = Server(stopping, "127.0.0.1:0", NewRegistry(), nil, func() error { return nil })
	response = httptest.NewRecorder()
	server.Handler.ServeHTTP(response, httptest.NewRequest(http.MethodGet, "/readyz", nil))
	if response.Code != http.StatusServiceUnavailable || !strings.Contains(response.Body.String(), "stopping") {
		t.Errorf("stopping: status %d, body %q", response.Code, response.Body.String())
	}
}
