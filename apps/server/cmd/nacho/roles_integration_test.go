//go:build integration

package main

import (
	"context"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime/debug"
	"strconv"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/google/uuid"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/realtime"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/testenv"
	"github.com/u-nik/nacho-chat/apps/server/internal/worker"
)

// process is a role of the binary that runs in the test, with the environment the chart gives it.
type process struct {
	public, internal string
	// spans counts what the role sent to its collector of traces.
	spans *atomic.Int32
	stop  func()
}

// startRole runs a role with every option on, against the services of the test run.
func startRole(t *testing.T, run func(context.Context) error, database *testenv.DB, change map[string]string) *process {
	t.Helper()
	ports := openPorts(t, 2)
	p := &process{public: ports[0], internal: ports[1], spans: &atomic.Int32{}}
	collector := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/v1/traces" {
			p.spans.Add(1)
		}
	}))
	t.Cleanup(collector.Close)
	limit := debug.SetMemoryLimit(-1)
	t.Cleanup(func() { debug.SetMemoryLimit(limit) })
	t.Setenv("GOMEMLIMIT", "")

	setEnv(t, everythingOn())
	app := database.App
	setEnv(t, map[string]string{
		"NACHO_DB_HOST": app.Host, "NACHO_DB_PORT": strconv.Itoa(int(app.Port)), "NACHO_DB_NAME": app.Name,
		"NACHO_DB_USER": app.User, "NACHO_DB_PASSWORD": app.Password, "NACHO_DB_SSLMODE": app.SSLMode,
		"NACHO_NATS_URL": testenv.NATSURL(t), "NACHO_NATS_REPLICAS": "1",
		"NACHO_HTTP_ADDR": p.public, "NACHO_INTERNAL_ADDR": p.internal,
		"NACHO_TRACES_ENDPOINT": collector.URL, "NACHO_TRACES_SAMPLE_RATIO": "1", "NACHO_MEMORY_LIMIT": strconv.Itoa(2 << 30),
	})
	setEnv(t, change)

	ctx, cancel := context.WithCancel(context.Background())
	stopped := make(chan error, 1)
	go func() { stopped <- run(ctx) }()
	done := false
	p.stop = func() {
		if done {
			return
		}
		done = true
		cancel()
		select {
		case err := <-stopped:
			if err != nil {
				t.Errorf("the role stopped with %v", err)
			}
		case <-time.After(shutdownGrace + 10*time.Second):
			t.Error("the role did not stop")
		}
	}
	t.Cleanup(p.stop)
	// Until something listens there, or the role gave up.
	within(t, 15*time.Second, "the role listens", func() bool {
		select {
		case err := <-stopped:
			done = true
			t.Fatalf("the role stopped with %v", err)
		default:
		}
		_, _, err := fetch(http.MethodGet, "http://"+p.internal+"/healthz")
		return err == nil
	})
	return p
}

// openPorts opens n ports of this machine and returns their addresses. The role gets the open port when it listens on
// one of them, so nothing else can take it before: not another test, and not a connection that needs a port to go out.
func openPorts(t *testing.T, n int) []string {
	t.Helper()
	open := map[string]net.Listener{}
	addresses := make([]string, 0, n)
	for range n {
		listener, err := net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { _ = listener.Close() })
		address := listener.Addr().String()
		open[address] = listener
		addresses = append(addresses, address)
	}
	before := listen
	t.Cleanup(func() { listen = before })
	listen = func(_ context.Context, network, address string) (net.Listener, error) {
		listener, ok := open[address]
		if !ok {
			return nil, fmt.Errorf("the role listens on %s %s, which its configuration does not name", network, address)
		}
		return listener, nil
	}
	return addresses
}

func within(t *testing.T, limit time.Duration, what string, met func() bool) {
	t.Helper()
	for deadline := time.Now().Add(limit); !met(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("not within %s: %s", limit, what)
		}
	}
}

func fetch(method, address string) (int, string, error) {
	request, err := http.NewRequest(method, address, nil)
	if err != nil {
		return 0, "", err
	}
	response, err := (&http.Client{Timeout: 5 * time.Second}).Do(request)
	if err != nil {
		return 0, "", err
	}
	defer func() { _ = response.Body.Close() }()
	body, err := io.ReadAll(response.Body)
	return response.StatusCode, string(body), err
}

func status(t *testing.T, method, address string) int {
	t.Helper()
	got, _, err := fetch(method, address)
	if err != nil {
		t.Fatal(err)
	}
	return got
}

// measured fails for every metric the internal port does not serve.
func (p *process) measured(t *testing.T, names ...string) {
	t.Helper()
	_, metrics, err := fetch(http.MethodGet, "http://"+p.internal+"/metrics")
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range names {
		if !strings.Contains(metrics, "\n"+name) {
			t.Errorf("the metrics lack %s", name)
		}
	}
}

// ended stops the role and looks at what it does to its process: the limit of the memory, the traces it still held.
func (p *process) ended(t *testing.T) {
	t.Helper()
	if got, want := debug.SetMemoryLimit(-1), int64(2<<30)/10*9; got != want {
		t.Errorf("the runtime may use %d bytes, want %d", got, want)
	}
	p.stop()
	if p.spans.Load() == 0 {
		t.Error("the role sent no traces")
	}
}

// The ports of a role are taken from the moment the test names them, and the role still gets them.
func TestNobodyTakesThePortsOfARoleBeforeItDoes(t *testing.T) { //nolint:paralleltest // sets how the process listens
	for _, address := range openPorts(t, 2) {
		if thief, err := net.Listen("tcp", address); err == nil {
			_ = thief.Close()
			t.Errorf("somebody else can listen on %s", address)
		}
		if _, err := listen(t.Context(), "tcp", address); err != nil {
			t.Errorf("the role listens on %s: %v", address, err)
		}
	}
}

// api as the binary runs it: what the constructor returns is started, served on both ports and asked for readiness.
func TestTheRoleAPIRunsWhatItIsPutTogetherFrom(t *testing.T) { //nolint:paralleltest // sets the environment of the process
	const script = "index-abcdefgh.js"
	dir := t.TempDir()
	if err := os.Mkdir(filepath.Join(dir, "assets"), 0o755); err != nil {
		t.Fatal(err)
	}
	for name, content := range map[string]string{
		"index.html":           `<script nonce="__NACHO_CSP_NONCE__">"__NACHO_PUBLIC_CONFIG__"</script>`,
		"manifest.webmanifest": `{"name":"Nacho"}`,
		"assets/" + script:     "// a build",
	} {
		if err := os.WriteFile(filepath.Join(dir, filepath.FromSlash(name)), []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	bucket := testenv.NewBucket(t)
	p := startRole(t, runAPI, testenv.Database(t), map[string]string{
		"NACHO_WEB_DIR": dir, "NACHO_S3_ENDPOINT": bucket.Endpoint.String(), "NACHO_S3_BUCKET": bucket.Bucket,
		"NACHO_S3_ACCESS_KEY": bucket.AccessKey, "NACHO_S3_SECRET_KEY": bucket.SecretKey,
	})

	// The bucket is not there at first, so the files of the build take a second: the pod is ready with them, not before.
	// Were nobody to put them there, it would be ready after half a minute regardless.
	within(t, 15*time.Second, "api ready", func() bool { return status(t, http.MethodGet, "http://"+p.internal+"/readyz") == http.StatusNoContent })
	files, _, err := storage.New(bucket).List(context.Background(), "web/assets/")
	if err != nil || len(files) != 1 || !strings.HasSuffix(files[0], "/"+script) {
		t.Errorf("api is ready with %q in its bucket (%v), want the file of its build", files, err)
	}

	if got, page, err := fetch(http.MethodGet, "http://"+p.public+"/"); err != nil || got != http.StatusOK || !strings.Contains(page, `"appName":"Acme Chat"`) {
		t.Errorf("GET /: status %d, body %q, %v", got, page, err)
	}
	if got := status(t, http.MethodGet, "http://"+p.public+"/api/v1/account"); got != http.StatusUnauthorized {
		t.Errorf("GET /api/v1/account without a session: status %d", got)
	}
	// What only comes from inside the cluster is on the internal port, and there alone.
	for path, refused := range map[string]int{api.CallEventsPath: http.StatusUnauthorized, auth.ProviderBackchannelLogoutPath + "company": http.StatusBadRequest} {
		if got := status(t, http.MethodPost, "http://"+p.internal+path); got != refused {
			t.Errorf("POST %s on the internal port: status %d, want %d", path, got, refused)
		}
		if got := status(t, http.MethodPost, "http://"+p.public+path); got != http.StatusMethodNotAllowed {
			t.Errorf("POST %s on the public port: status %d", path, got)
		}
	}
	p.measured(t, "go_goroutines", `nacho_db_connections_max{role="api"}`, "nacho_nats_connected 1", `nacho_http_requests_total{`)
	p.ended(t)
}

// realtime as the binary runs it: the connection of a browser opens, ends with its session and with the pod, and there
// is no room for more than the pod may hold.
func TestTheRoleRealtimeRunsWhatItIsPutTogetherFrom(t *testing.T) { //nolint:paralleltest // sets the environment of the process
	ctx := context.Background()
	database := testenv.Database(t)
	p := startRole(t, runRealtime, database, map[string]string{"NACHO_REALTIME_MAX_CONNECTIONS": "1"})
	within(t, 15*time.Second, "realtime ready", func() bool { return status(t, http.MethodGet, "http://"+p.internal+"/readyz") == http.StatusNoContent })

	// The sessions api would start, with the keys of the same installation.
	cfg, err := config.LoadAPI()
	if err != nil {
		t.Fatal(err)
	}
	box, err := secret.NewBox(cfg.SecretKeys)
	if err != nil {
		t.Fatal(err)
	}
	jobs, err := worker.NewInserter(database.Pool)
	if err != nil {
		t.Fatal(err)
	}
	sessions := auth.NewManager(database.Pool, box, testenv.NATS(t), jobs)
	account := uuid.New()
	if _, err := database.Pool.Exec(ctx, "insert into accounts (id, email, name) values ($1, 'ada@example.com', 'Ada')", account); err != nil {
		t.Fatal(err)
	}
	signIn := func() (string, auth.Identity) {
		t.Helper()
		token, err := sessions.StartOwn(ctx, account)
		if err != nil {
			t.Fatal(err)
		}
		request := httptest.NewRequest(http.MethodGet, "/", nil)
		request.AddCookie(&http.Cookie{Name: auth.SessionCookie, Value: token})
		identity, err := sessions.Lookup(ctx, request)
		if err != nil {
			t.Fatal(err)
		}
		return token, identity
	}
	address := url.URL{Scheme: "ws", Host: p.public, Path: realtime.Path}
	dial := func(token string) (*websocket.Conn, *http.Response, error) {
		dialCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		return websocket.Dial(dialCtx, address.String(), &websocket.DialOptions{HTTPHeader: http.Header{
			"Origin": {"https://app.nacho.example"}, "Cookie": {auth.SessionCookie + "=" + token},
		}})
	}
	connect := func(token string) *websocket.Conn {
		t.Helper()
		var conn *websocket.Conn
		// The place of a connection that just ended is free a moment later.
		within(t, 5*time.Second, "a connection", func() bool {
			opened, _, err := dial(token)
			conn = opened
			return err == nil
		})
		t.Cleanup(func() { _ = conn.CloseNow() })
		readCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		if _, hello, err := conn.Read(readCtx); err != nil || !strings.Contains(string(hello), `"type":"hello"`) {
			t.Fatalf("the first message: %q, %v", hello, err)
		}
		return conn
	}
	closed := func(conn *websocket.Conn) websocket.StatusCode {
		t.Helper()
		readCtx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		for {
			if _, _, err := conn.Read(readCtx); err != nil {
				return websocket.CloseStatus(err)
			}
		}
	}

	token, identity := signIn()
	first := connect(token)
	if conn, response, err := dial(token); err == nil {
		_ = conn.CloseNow()
		t.Error("the pod holds a second connection above its limit of one")
	} else if response == nil || response.StatusCode != http.StatusServiceUnavailable {
		t.Errorf("a second connection: %v, want status 503", err)
	}
	if err := sessions.End(ctx, identity.SessionID); err != nil {
		t.Fatal(err)
	}
	if got := closed(first); got != realtime.CloseSessionEnded {
		t.Errorf("the connection of an ended session closed with %d, want %d", got, realtime.CloseSessionEnded)
	}

	token, _ = signIn()
	second := connect(token)
	p.measured(t, "go_goroutines", `nacho_db_connections_max{role="realtime"}`, "nacho_nats_connected 1", "nacho_realtime_connections 1")
	goodbye := make(chan websocket.StatusCode, 1)
	go func() { goodbye <- closed(second) }()
	p.ended(t)
	if got := <-goodbye; got != websocket.StatusGoingAway {
		t.Errorf("a connection of a pod that stops closed with %d, want %d", got, websocket.StatusGoingAway)
	}
}
