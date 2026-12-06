package httpx

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/testutil"
)

func wrap(mux *http.ServeMux, metrics *Metrics) http.Handler {
	return Wrap(mux, metrics, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
	})
}

func TestWrapAssignsAndKeepsRequestIDs(t *testing.T) {
	mux := http.NewServeMux()
	var seen string
	mux.HandleFunc("GET /thing", func(_ http.ResponseWriter, r *http.Request) { seen = RequestID(r.Context()) })
	handler := wrap(mux, NewMetrics(prometheus.NewRegistry(), "test"))

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/thing", nil))
	generated := recorder.Header().Get("X-Request-Id")
	if generated == "" || generated != seen {
		t.Fatalf("generated id: header %q, context %q", generated, seen)
	}

	cases := map[string]bool{
		"0123456789abcdef-ingress": true,
		"short":                    false,
		"with space 0123456789":    false,
		"line\nbreak0123456789":    false,
	}
	for id, kept := range cases {
		request := httptest.NewRequest(http.MethodGet, "/thing", nil)
		request.Header.Set("X-Request-Id", id)
		recorder := httptest.NewRecorder()
		handler.ServeHTTP(recorder, request)
		if got := recorder.Header().Get("X-Request-Id"); (got == id) != kept {
			t.Errorf("incoming id %q: answered with %q, kept should be %v", id, got, kept)
		}
	}
}

func TestWrapRecoversPanicsAndCountsByRoutePattern(t *testing.T) {
	registry := prometheus.NewRegistry()
	metrics := NewMetrics(registry, "test")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /things/{id}", func(http.ResponseWriter, *http.Request) { panic("boom") })
	handler := wrap(mux, metrics)

	recorder := httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/things/secret-identifier", nil))
	if recorder.Code != http.StatusInternalServerError {
		t.Fatalf("status after panic = %d", recorder.Code)
	}

	// The label is the pattern: paths can hold identifiers and would make the series unbounded.
	if got := testutil.ToFloat64(metrics.requests.WithLabelValues("GET", "GET /things/{id}", "500")); got != 1 {
		t.Errorf("requests{route=pattern,status=500} = %v, want 1", got)
	}

	recorder = httptest.NewRecorder()
	handler.ServeHTTP(recorder, httptest.NewRequest(http.MethodGet, "/nowhere", nil))
	if got := testutil.ToFloat64(metrics.requests.WithLabelValues("GET", "unmatched", "404")); got != 1 {
		t.Errorf("requests{route=unmatched,status=404} = %v, want 1", got)
	}
}

// A handler that breaks a response off after the status went out still counts, with that status.
func TestWrapCountsAResponseBrokenOff(t *testing.T) {
	metrics := NewMetrics(prometheus.NewRegistry(), "test")
	mux := http.NewServeMux()
	mux.HandleFunc("GET /download", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
		panic(http.ErrAbortHandler)
	})
	handler := wrap(mux, metrics)

	func() {
		defer func() {
			if err, ok := recover().(error); !ok || !errors.Is(err, http.ErrAbortHandler) {
				t.Errorf("recovered %v, want the abort passed on to the server", err)
			}
		}()
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/download", nil))
	}()
	if got := testutil.ToFloat64(metrics.requests.WithLabelValues("GET", "GET /download", "200")); got != 1 {
		t.Errorf("requests{route=/download,status=200} = %v, want 1", got)
	}
}

// A client may send any token as method; the label must not grow with them.
func TestWrapCountsUnknownMethodsUnderOneLabel(t *testing.T) {
	metrics := NewMetrics(prometheus.NewRegistry(), "test")
	handler := wrap(http.NewServeMux(), metrics)

	for _, method := range []string{"X1", "X2", "PROPFIND"} {
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(method, "/nowhere", nil))
	}
	if got := testutil.ToFloat64(metrics.requests.WithLabelValues("other", "unmatched", "404")); got != 3 {
		t.Errorf("requests{method=other} = %v, want 3", got)
	}
	if got := testutil.CollectAndCount(metrics.requests); got != 1 {
		t.Errorf("%d series for three made-up methods, want 1", got)
	}
}

// A WebSocket connection lives for hours inside its handler. It counts as a request when it is
// accepted, with the time the handshake took.
func TestWrapRecordsAnUpgradeWhenItHappens(t *testing.T) {
	metrics := NewMetrics(prometheus.NewRegistry(), "test")
	mux := http.NewServeMux()
	upgraded := make(chan struct{})
	release := make(chan struct{})
	mux.HandleFunc("GET /ws", func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusSwitchingProtocols)
		close(upgraded)
		<-release
	})
	handler := wrap(mux, metrics)

	done := make(chan struct{})
	go func() {
		defer close(done)
		handler.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest(http.MethodGet, "/ws", nil))
	}()
	<-upgraded
	if got := testutil.ToFloat64(metrics.requests.WithLabelValues("GET", "GET /ws", "101")); got != 1 {
		t.Errorf("requests{status=101} = %v while the connection is open, want 1", got)
	}
	close(release)
	<-done
	if got := testutil.ToFloat64(metrics.requests.WithLabelValues("GET", "GET /ws", "101")); got != 1 {
		t.Errorf("requests{status=101} = %v after the connection closed, want still 1", got)
	}
}
