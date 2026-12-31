package api_test

import (
	"bytes"
	"context"
	"maps"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/auth"
	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof"
	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/push"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
	"github.com/u-nik/nacho-chat/apps/server/internal/urls"
)

// optional are the dependencies api does without. Every other one is required; a new one that is not is named here.
var optional = []string{
	"AppName", "TrustedProxies", "PasswordSignIn", "Passkeys", "Providers", "Captcha", "LinkPreviews", "OutboundIntegrations", "Calls",
	"CallPeople", "SearchEngine", "ConnectedApplications", "ClientErrorReports", "Applications", "ManageBucket", "UploadOrigins",
}

// required is what api needs, and nothing that is connected to anything: enough to put it together.
func required(t *testing.T) api.Dependencies {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), "postgres://nacho_app@127.0.0.1:1/nacho")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	box, err := secret.NewBox([][]byte{bytes.Repeat([]byte{4}, 32)})
	if err != nil {
		t.Fatal(err)
	}
	passwords, err := auth.NewPasswords(auth.PasswordParams{Memory: 64, Passes: 1, Lanes: 1, SaltLen: 16, KeyLen: 32})
	if err != nil {
		t.Fatal(err)
	}
	pusher, err := push.NewSender(push.Config{Subject: "https://app.nacho.example"})
	if err != nil {
		t.Fatal(err)
	}
	files := &url.URL{Scheme: "https", Host: "files.nacho.example"}
	return api.Dependencies{
		Pool:   pool,
		Bus:    &nats.Conn{},
		Store:  storage.New(storage.Config{Endpoint: files, PublicURL: files, Bucket: "nacho-files"}),
		Box:    box,
		Public: urls.New(&url.URL{Scheme: "https", Host: "app.nacho.example"}),
		WebDir: webClient(t, nil),
		Installation: installation.Settings{
			Registration:  installation.Registration{Mode: installation.RegistrationOpen},
			SpaceCreation: installation.SpaceCreationEveryone,
		},
		Passwords: passwords,
		Push:      pusher,
		Outbound:  outbound.New(outbound.Config{}),
		DNS:       dnsproof.New(),
		Limits:    ratelimit.NewSet(ratelimit.Defaults(), nil),
		Metrics:   prometheus.NewRegistry(),
	}
}

// What is required alone puts api together, and api names what of it is missing: a part cannot be left out in silence.
func TestAPIIsNotPutTogetherWithoutWhatItNeeds(t *testing.T) {
	if _, err := api.New(required(t)); err != nil {
		t.Fatalf("api with everything required and no option: %v", err)
	}
	fields := reflect.TypeFor[api.Dependencies]()
	for i := range fields.NumField() {
		name := fields.Field(i).Name
		if slices.Contains(optional, name) {
			continue
		}
		deps := required(t)
		reflect.ValueOf(&deps).Elem().Field(i).SetZero()
		if _, err := api.New(deps); err == nil || !strings.HasSuffix(err.Error(), "without "+name) {
			t.Errorf("api without %s: %v", name, err)
		}
	}
	_, err := api.New(api.Dependencies{})
	if err == nil || !strings.HasSuffix(err.Error(), "without Pool, Bus, Store, Box, Public, WebDir, Installation, Passwords, Push, Outbound, DNS, Limits, Metrics") {
		t.Errorf("api without anything: %v", err)
	}
}

// Half of what an option needs is no option: calls need their size, an installation both of its settings.
func TestAPIRefusesHalfAnOption(t *testing.T) {
	for name, change := range map[string]func(*api.Dependencies){
		"CallPeople": func(deps *api.Dependencies) {
			deps.Calls = media.New(media.Config{PublicURL: &url.URL{Scheme: "https", Host: "calls.nacho.example"}, APIURL: &url.URL{Scheme: "http", Host: "livekit"}})
		},
		"Installation": func(deps *api.Dependencies) { deps.Installation.SpaceCreation = "" },
	} {
		deps := required(t)
		change(&deps)
		if _, err := api.New(deps); err == nil || !strings.HasSuffix(err.Error(), "without "+name) {
			t.Errorf("api without %s: %v", name, err)
		}
	}
}

// webClient is a build of the web client as api needs one: the page, the manifest and further files by their name.
func webClient(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	build := map[string]string{
		"index.html": `<!doctype html><script id="public-config" type="application/json">"__NACHO_PUBLIC_CONFIG__"</script>` +
			`<script type="module" nonce="__NACHO_CSP_NONCE__"></script>`,
		"manifest.webmanifest": `{"name":"Nacho","short_name":"Nacho"}`,
	}
	maps.Copy(build, files)
	for name, content := range build {
		file := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}
