package apierror_test

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/apierror"
	"github.com/u-nik/nacho-chat/apps/server/internal/httpx"
)

type body struct {
	Code      string                `json:"code"`
	Error     string                `json:"error"`
	RequestID string                `json:"requestId"`
	Fields    []apierror.FieldError `json:"fields"`
}

// write answers a request with err the way a handler does, behind the wrapper that assigns request ids.
func write(t *testing.T, err error) (*http.Response, body) {
	t.Helper()
	handler := httpx.Wrap(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		apierror.Write(w, r, err)
	}), httpx.NewMetrics(prometheus.NewRegistry(), "test"), nil)
	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/", nil))

	response := recorder.Result()
	var decoded body
	if err := json.NewDecoder(response.Body).Decode(&decoded); err != nil {
		t.Fatalf("response is not JSON: %v", err)
	}
	return response, decoded
}

func TestWriteUsesTheUniformFormat(t *testing.T) {
	response, got := write(t, apierror.Unauthenticated())

	if response.StatusCode != http.StatusUnauthorized || got.Code != "unauthenticated" || got.Error == "" {
		t.Errorf("status %d, body %+v", response.StatusCode, got)
	}
	if got.RequestID == "" || got.RequestID != response.Header.Get("X-Request-Id") {
		t.Errorf("requestId %q does not match the header %q", got.RequestID, response.Header.Get("X-Request-Id"))
	}
	if response.Header.Get("Content-Type") != "application/json" || response.Header.Get("Cache-Control") != "no-store" {
		t.Errorf("headers = %v", response.Header)
	}
}

func TestWriteFindsWrappedErrors(t *testing.T) {
	response, got := write(t, fmt.Errorf("load space: %w", apierror.NotFound()))
	if response.StatusCode != http.StatusNotFound || got.Code != "not_found" {
		t.Errorf("status %d, code %q", response.StatusCode, got.Code)
	}
}

func TestWriteListsFieldErrors(t *testing.T) {
	err := apierror.InvalidRequest("name is too long")
	err.Fields = []apierror.FieldError{{Field: "name", Code: "too_long"}}
	_, got := write(t, err)
	if len(got.Fields) != 1 || got.Fields[0].Field != "name" || got.Fields[0].Code != "too_long" {
		t.Errorf("fields = %+v", got.Fields)
	}
}

// What the database, NATS or Keycloak said stays in the log.
func TestWriteHidesInternalMessages(t *testing.T) {
	response, got := write(t, errors.New(`pq: relation "accounts" does not exist at 10.0.0.5`))

	if response.StatusCode != http.StatusInternalServerError || got.Code != "internal" {
		t.Errorf("status %d, code %q", response.StatusCode, got.Code)
	}
	if strings.Contains(got.Error, "accounts") || strings.Contains(got.Error, "10.0.0.5") {
		t.Errorf("response reveals the internal message: %q", got.Error)
	}
	if got.RequestID == "" {
		t.Error("an internal error needs the requestId to be found in the log")
	}
}

// A statement that the database broke off at its limit is no fault of the server: the client may try again, and is told
// when.
func TestWriteTellsAClientToTryAgainAfterADatabaseLimit(t *testing.T) {
	for name, tc := range map[string]struct {
		sqlState string
		status   int
		code     string
		retry    string
	}{
		"statement timeout": {"57014", http.StatusServiceUnavailable, "temporarily_unavailable", "2"},
		"lock timeout":      {"55P03", http.StatusServiceUnavailable, "temporarily_unavailable", "2"},
		"another refusal":   {"42P01", http.StatusInternalServerError, "internal", ""},
	} {
		t.Run(name, func(t *testing.T) {
			response, got := write(t, fmt.Errorf("list messages: %w", &pgconn.PgError{Code: tc.sqlState, Message: "in relation accounts"}))
			if response.StatusCode != tc.status || got.Code != tc.code || response.Header.Get("Retry-After") != tc.retry {
				t.Errorf("status %d, code %q, Retry-After %q; want %d, %q, %q",
					response.StatusCode, got.Code, response.Header.Get("Retry-After"), tc.status, tc.code, tc.retry)
			}
			if strings.Contains(got.Error, "accounts") || got.RequestID == "" {
				t.Errorf("body %+v: want a request id and nothing of what the database said", got)
			}
		})
	}
}
