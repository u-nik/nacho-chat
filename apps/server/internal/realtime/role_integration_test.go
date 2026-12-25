//go:build integration

package realtime

import (
	"bytes"
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// The role as New puts it together, with its option on: it holds no more connections than the installation lets it,
// tells browsers to load again after a break in the connection to NATS, answers nothing but its path and counts what
// it does.
func TestTheRoleIsPutTogetherWhole(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	database := testenv.Database(t)
	base, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	bus, metrics := testenv.NATS(t), prometheus.NewRegistry()
	role, err := New(Dependencies{
		Pool: database.Pool, Bus: bus, PresenceReplicas: 1, Public: urls.New(base), Metrics: metrics, MaxConnections: 1,
	})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(role.Close)
	// Everybody is told at once, not over some seconds.
	role.Connections.SetSpread(0, 0)
	if err := role.Start(); err != nil {
		t.Fatal(err)
	}
	listener := httptest.NewServer(role.Handler)
	t.Cleanup(listener.Close)
	t.Cleanup(func() {
		stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		role.Shutdown(stopCtx)
	})
	h := &harness{server: role.Connections, url: "ws" + strings.TrimPrefix(listener.URL, "http") + Path}

	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{5}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	account := uuid.New()
	if _, err := database.Pool.Exec(ctx, "insert into accounts (id, email, name) values ($1, 'ada@example.com', 'Ada')", account); err != nil {
		t.Fatal(err)
	}
	token, err := auth.NewManager(database.Pool, box, testenv.NATS(t), jobs).StartOwn(ctx, account)
	if err != nil {
		t.Fatal(err)
	}

	conn, _, err := h.dial(t, origin, token)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { _ = conn.CloseNow() })
	if hello := next(t, conn); !strings.Contains(hello, `"type":"hello"`) {
		t.Fatalf("received %q, want hello", hello)
	}
	if above, response, err := h.dial(t, origin, token); err == nil {
		_ = above.CloseNow()
		t.Error("the pod holds a second connection above its limit of one")
	} else if response == nil || response.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("a second connection: %v, want status 503", err)
	}

	if err := bus.ForceReconnect(); err != nil {
		t.Fatal(err)
	}
	if got := next(t, conn); got != `{"type":"resync"}` {
		t.Errorf("after the connection to NATS broke, received %q, want resync", got)
	}

	response, err := http.Get(listener.URL + "/elsewhere")
	if err != nil {
		t.Fatal(err)
	}
	_ = response.Body.Close()
	if response.StatusCode != http.StatusNotFound || !strings.HasPrefix(response.Header.Get("Content-Type"), "application/json") {
		t.Errorf("GET /elsewhere: status %d, %s, want 404 in the error format", response.StatusCode, response.Header.Get("Content-Type"))
	}
	families, err := metrics.Gather()
	if err != nil {
		t.Fatal(err)
	}
	counted := map[string]bool{}
	for _, family := range families {
		counted[family.GetName()] = true
	}
	for _, name := range []string{"nacho_realtime_connections", "nacho_http_requests_total"} {
		if !counted[name] {
			t.Errorf("the metrics of the role lack %s", name)
		}
	}
}
