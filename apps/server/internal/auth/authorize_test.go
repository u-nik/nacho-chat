package auth

import (
	"bytes"
	"html"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// newRoutes builds the routes of connecting; what is tested here ends before the first database access.
func newRoutes(t *testing.T) *Authorization {
	t.Helper()
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{7}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	origin, err := url.Parse("https://chat.example")
	if err != nil {
		t.Fatal(err)
	}
	return NewAuthorization(NewHandlers(nil, box, urls.New(origin), nil, installation.Registration{}), nil, nil, nil, "Nacho")
}

// The browser goes back through a page of its own, never a redirect: a browser checks a redirect after a form, and
// every further one, against the page of the form. The page names the address as it is, and nothing in it is markup.
func TestTheBrowserGoesBackThroughAPage(t *testing.T) {
	a := newRoutes(t)
	for name, tc := range map[string]struct{ back, want string }{
		"plain":           {"https://assistant.example/back", "https://assistant.example/back?code=c&iss=https%3A%2F%2Fchat.example&state=s%22%3E%3Cb"},
		"with a query":    {"https://assistant.example/back?from=a'b(c)", "https://assistant.example/back?from=a'b(c)&code=c&iss=https%3A%2F%2Fchat.example&state=s%22%3E%3Cb"},
		"on the computer": {"http://127.0.0.1:52011/", "http://127.0.0.1:52011/?code=c&iss=https%3A%2F%2Fchat.example&state=s%22%3E%3Cb"},
	} {
		w := httptest.NewRecorder()
		a.leave(w, httptest.NewRequest(http.MethodPost, authorizeConfirmPath, nil),
			ConnectionRequest{Name: `</title><script>"`, RedirectURI: tc.back, State: `s"><b`}, url.Values{"code": {"c"}})
		page := w.Body.String()
		if w.Code != http.StatusOK || w.Header().Get("Location") != "" || !strings.Contains(page, `content="0; url=`+html.EscapeString(tc.want)+`"`) {
			t.Errorf("%s: %d %s", name, w.Code, page)
		}
		if strings.Contains(page, "<script") || strings.Contains(page, "<b>") {
			t.Errorf("%s: what an application sent is markup: %s", name, page)
		}
		if w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("Referrer-Policy") != "no-referrer" ||
			w.Header().Get("Content-Security-Policy") != leavingPolicy {
			t.Errorf("%s: headers %v", name, w.Header())
		}
	}
}

// What counts as a request at all also survives the sign-in: sealed, the longest one fits where the sign-in leads back.
func TestTheLongestRequestOutlivesTheSignIn(t *testing.T) {
	a := newRoutes(t)
	a.now = func() time.Time { return time.Unix(9_999_999_999, 0) }
	query := url.Values{
		"client_id": {"https://assistant.example/"}, "redirect_uri": {"https://assistant.example/back"}, "response_type": {"code"},
		"code_challenge": {strings.Repeat("a", 43)}, "code_challenge_method": {"S256"}, "resource": {"https://chat.example/mcp"},
		"state": {strings.Repeat("s", maxStateLength)},
	}
	query.Set("client_id", query.Get("client_id")+strings.Repeat("a", maxRequestLength-len(query.Encode())))
	if _, ok := a.parse(query); !ok {
		t.Fatal("the longest request does not count")
	}
	next, err := a.resuming(query)
	if err != nil || len(next) > maxReturnToBytes {
		t.Errorf("the sign-in leads back to %d characters, %v; at most %d", len(next), err, maxReturnToBytes)
	}
	query.Set("client_id", query.Get("client_id")+"a")
	if _, ok := a.parse(query); ok {
		t.Error("a longer one counts")
	}
}
