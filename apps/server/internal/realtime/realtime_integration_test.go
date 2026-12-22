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

	"github.com/coder/websocket"
	"github.com/google/uuid"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/chat"
	"github.com/u-nik/nacho-chat/apps/server/internal/events"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/tenant"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// The whole way of a sign-out: api deletes the session and announces it on NATS, realtime closes the
// connections of that session and of no other.
func TestSignOutClosesTheConnectionsOfThatSession(t *testing.T) {
	ctx := context.Background()
	database := testenv.Database(t)
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{5}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	manager := auth.NewManager(database.Pool, box, testenv.NATS(t), jobs)

	base, err := url.Parse(origin)
	if err != nil {
		t.Fatal(err)
	}
	subscriber := testenv.NATS(t)
	tenants := tenant.New(database.Pool, nil)
	audience := chat.NewAudience(tenants)
	bus := events.NewListener(subscriber)
	t.Cleanup(bus.Close)
	store := events.NewPresenceStore(subscriber, 1)
	server := NewServer(auth.NewStore(database.Pool), auth.NewBotTokens(tenants), audience, bus, store, urls.New(base), prometheus.NewRegistry())
	stop, err := server.Start()
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(stop)
	listener := httptest.NewServer(server)
	t.Cleanup(listener.Close)
	t.Cleanup(func() {
		stopCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		server.Shutdown(stopCtx)
	})
	h := &harness{server: server, url: "ws" + strings.TrimPrefix(listener.URL, "http")}

	connect := func(token string) *websocket.Conn {
		t.Helper()
		conn, _, err := h.dial(t, origin, token)
		if err != nil {
			t.Fatalf("dial: %v", err)
		}
		t.Cleanup(func() { _ = conn.CloseNow() })
		readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if _, _, err := conn.Read(readCtx); err != nil {
			t.Fatalf("read hello: %v", err)
		}
		return conn
	}
	start := func(subject string) (string, auth.Identity) {
		t.Helper()
		accountID := uuid.New()
		if _, err := database.Pool.Exec(ctx, "insert into accounts (id, email, name) values ($1, $2, $3)", accountID, subject+"@example.com", subject); err != nil {
			t.Fatal(err)
		}
		token, err := manager.StartOwn(ctx, accountID)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		request.AddCookie(&http.Cookie{Name: auth.SessionCookie, Value: token})
		identity, err := manager.Lookup(ctx, request)
		if err != nil {
			t.Fatal(err)
		}
		return token, identity
	}

	adaToken, ada := start("ada")
	graceToken, _ := start("grace")
	adaTabs := []*websocket.Conn{connect(adaToken), connect(adaToken)}
	graceTab := connect(graceToken)
	// The subscription of the server must be known to NATS before the event is published.
	if err := subscriber.Flush(); err != nil {
		t.Fatal(err)
	}

	if err := manager.End(ctx, ada.SessionID); err != nil {
		t.Fatalf("End: %v", err)
	}
	for i, tab := range adaTabs {
		if status := closeStatus(t, tab); status != CloseSessionEnded {
			t.Errorf("tab %d of the signed-out session closed with %d, want %d", i, status, CloseSessionEnded)
		}
	}

	// The other person stays connected: the server still answers a ping on her connection.
	pingCtx, cancel := context.WithTimeout(graceTab.CloseRead(ctx), 5*time.Second)
	defer cancel()
	if err := graceTab.Ping(pingCtx); err != nil {
		t.Fatalf("the connection of another session did not survive the sign-out: %v", err)
	}

	// The cookie of the ended session opens no new connection.
	if conn, response, err := h.dial(t, origin, adaToken); err == nil {
		_ = conn.CloseNow()
		t.Fatal("the ended session opened a new connection")
	} else if response == nil || response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("response = %v, want 401", response)
	}
}
