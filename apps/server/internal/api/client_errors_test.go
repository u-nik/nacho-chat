package api

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"

	"github.com/u-nik/nacho-chat/apps/server/internal/clienterrors"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// An installation that wants no reports has no routes for them, whatever arrives there.
func TestWithoutReportsTheirRoutesDoNotExist(t *testing.T) {
	const page = "https://app.nacho.example"
	public := urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"})
	for name, request := range map[string]struct{ path, contentType, body string }{
		"an error of the client": {"/api/v1/client-errors", "application/json", `{"build":"dev","kind":"uncaught","name":"TypeError","stack":[]}`},
		"a violation": {"/api/v1/csp-reports?build=dev", "application/csp-report",
			`{"csp-report":{"effective-directive":"img-src","blocked-uri":"https://elsewhere.example/a.png"}}`},
	} {
		for wanted, log := range map[int]*clienterrors.Log{http.StatusNoContent: clienterrors.NewLog(), http.StatusNotFound: nil} {
			mux := http.NewServeMux()
			register(mux, nil, nil, nil, nil, nil, public, nil, 0, nil, nil, nil, nil, nil, nil, log)
			r := httptest.NewRequest(http.MethodPost, page+request.path, strings.NewReader(request.body))
			r.Header.Set("Content-Type", request.contentType)
			r.Header.Set("Origin", page)
			r.Header.Set(csrfHeader, "1")
			w := httptest.NewRecorder()
			mux.ServeHTTP(w, r)
			if w.Code != wanted {
				t.Errorf("%s, reports %t: status %d, want %d: %s", name, log != nil, w.Code, wanted, w.Body)
			}
		}
	}
}
