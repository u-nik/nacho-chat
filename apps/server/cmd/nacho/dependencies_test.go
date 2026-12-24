package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"maps"
	"net/url"
	"reflect"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
)

// everythingOn is the environment of api and realtime of an installation that has every option on.
func everythingOn() map[string]string {
	return map[string]string{
		"NACHO_DB_HOST": "127.0.0.1", "NACHO_DB_NAME": "nacho", "NACHO_DB_USER": "nacho_app", "NACHO_DB_PASSWORD": "database-password",
		"NACHO_NATS_URL": "nats://127.0.0.1:4222", "NACHO_PUBLIC_URL": "https://app.nacho.example",
		"NACHO_SECRET_KEYS": base64.StdEncoding.EncodeToString(bytes.Repeat([]byte{5}, 32)), "NACHO_WEB_DIR": "/app/web",
		"NACHO_S3_ENDPOINT": "http://127.0.0.1:9000", "NACHO_S3_PUBLIC_URL": "https://files.nacho.example", "NACHO_S3_BUCKET": "nacho-files",
		"NACHO_S3_ACCESS_KEY": "object-store-key", "NACHO_S3_SECRET_KEY": "object-store-secret",

		"NACHO_S3_MANAGE_BUCKET": "true", "NACHO_S3_UPLOAD_ORIGINS": "https://desktop.nacho.example",
		"NACHO_APP_NAME": "Acme Chat", "NACHO_LINK_PREVIEWS": "true", "NACHO_OUTBOUND_INTEGRATIONS": "true",
		"NACHO_PUSH_VAPID_PRIVATE_KEY": base64.RawURLEncoding.EncodeToString(bytes.Repeat([]byte{7}, 32)),
		"NACHO_CAPTCHA_KEY":            "a key of at least sixteen characters",
		"NACHO_SIGN_IN_PASSWORD":       "true",
		"NACHO_SIGN_IN_PROVIDERS":      `[{"id":"company","name":"Company","issuer":"https://sso.example.com","clientId":"nacho","followSession":true}]`,

		"NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY": "company-secret",

		"NACHO_CALLS_PUBLIC_URL": "https://calls.nacho.example", "NACHO_CALLS_API_URL": "http://127.0.0.1:7880",
		"NACHO_CALLS_API_KEY": "calls-key", "NACHO_CALLS_API_SECRET": "a secret of at least thirty-two characters",
		"NACHO_CALLS_MAX_PARTICIPANTS": "7",
		"NACHO_MCP_ENABLED":            "true",
		"NACHO_MCP_APPLICATIONS":       `[{"clientId":"cli","name":"Command line","redirectUris":["http://127.0.0.1/callback"]}]`,

		"NACHO_REALTIME_MAX_CONNECTIONS": "100", "NACHO_NATS_REPLICAS": "3",
	}
}

func setEnv(t *testing.T, env map[string]string) {
	t.Helper()
	for name, value := range env {
		t.Setenv(name, value)
	}
}

// connections are those of a role, to nothing: enough to look at what it is put together from.
func connections(t *testing.T) (*pgxpool.Pool, *nats.Conn) {
	t.Helper()
	pool, err := pgxpool.New(context.Background(), "postgres://nacho_app@127.0.0.1:1/nacho")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	return pool, &nats.Conn{}
}

// given are the fields of dependencies that are not at their zero value; a list without entries counts as zero.
func given(dependencies any) []string {
	var names []string
	value := reflect.ValueOf(dependencies)
	for i := range value.NumField() {
		field := value.Field(i)
		if field.IsZero() || (field.Kind() == reflect.Slice && field.Len() == 0) {
			continue
		}
		names = append(names, value.Type().Field(i).Name)
	}
	return names
}

// What the installation sets arrives at api: with every option on nothing of its dependencies is left out, and each
// option switched off takes away what it stands for and nothing else.
func TestEveryOptionOfTheConfigurationArrivesAtAPI(t *testing.T) {
	load := func(t *testing.T, change map[string]string) api.Dependencies {
		t.Helper()
		env := everythingOn()
		maps.Copy(env, change)
		setEnv(t, env)
		cfg, err := config.LoadAPI()
		if err != nil {
			t.Fatal(err)
		}
		pool, bus := connections(t)
		deps, err := apiDependencies(cfg, pool, bus, prometheus.NewRegistry())
		if err != nil {
			t.Fatal(err)
		}
		// The rest of the code asks the providers for their list, and an empty one is none.
		if len(deps.Providers.List()) == 0 {
			deps.Providers = nil
		}
		return deps
	}

	on := load(t, nil)
	all := given(on)
	for field := range reflect.TypeFor[api.Dependencies]().Fields() {
		if !slices.Contains(all, field.Name) {
			t.Errorf("with every option on, api gets no %s", field.Name)
		}
	}
	if on.AppName != "Acme Chat" || on.CallPeople != 7 || on.WebDir != "/app/web" || !on.Push.Enabled() ||
		on.Public.Origin() != "https://app.nacho.example" || on.Store.PublicOrigin() != "https://files.nacho.example" ||
		on.Calls.PublicURL().Host != "calls.nacho.example" || !slices.Equal(on.UploadOrigins, []string{"https://desktop.nacho.example"}) {
		t.Errorf("api gets %+v", on)
	}
	if providers := on.Providers.List(); len(providers) != 1 || providers[0].ID != "company" || providers[0].Name != "Company" {
		t.Errorf("providers %+v", providers)
	}
	if applications := on.Applications; len(applications) != 1 || applications[0].ClientID != "cli" || applications[0].Name != "Command line" || len(applications[0].RedirectURIs) != 1 {
		t.Errorf("applications %+v", applications)
	}

	for name, tc := range map[string]struct {
		value string
		off   []string
	}{
		"NACHO_APP_NAME":              {"", []string{"AppName"}},
		"NACHO_SIGN_IN_PASSWORD":      {"false", []string{"PasswordSignIn"}},
		"NACHO_SIGN_IN_PROVIDERS":     {"", []string{"Providers"}},
		"NACHO_CAPTCHA_KEY":           {"", []string{"Captcha"}},
		"NACHO_LINK_PREVIEWS":         {"false", []string{"LinkPreviews"}},
		"NACHO_OUTBOUND_INTEGRATIONS": {"false", []string{"OutboundIntegrations"}},
		"NACHO_CALLS_PUBLIC_URL":      {"", []string{"Calls", "CallPeople"}},
		"NACHO_MCP_ENABLED":           {"false", []string{"ConnectedApplications"}},
		"NACHO_MCP_APPLICATIONS":      {"", []string{"Applications"}},
		"NACHO_S3_MANAGE_BUCKET":      {"false", []string{"ManageBucket"}},
		"NACHO_S3_UPLOAD_ORIGINS":     {"", []string{"UploadOrigins"}},
	} {
		t.Run(name, func(t *testing.T) {
			got := given(load(t, map[string]string{name: tc.value}))
			want := slices.DeleteFunc(slices.Clone(all), func(field string) bool { return slices.Contains(tc.off, field) })
			if !slices.Equal(got, want) {
				t.Errorf("api gets %v, want %v", got, want)
			}
		})
	}
}

// The addresses of the installation itself are never those of a user.
func TestAPICallsNoneOfItsOwnAddresses(t *testing.T) {
	setEnv(t, everythingOn())
	cfg, err := config.LoadAPI()
	if err != nil {
		t.Fatal(err)
	}
	pool, bus := connections(t)
	deps, err := apiDependencies(cfg, pool, bus, prometheus.NewRegistry())
	if err != nil {
		t.Fatal(err)
	}
	for _, own := range []string{"app.nacho.example", "files.nacho.example"} {
		if err := deps.Outbound.Allowed(&url.URL{Scheme: "https", Host: own, Path: "/"}); err == nil {
			t.Errorf("api would call %s", own)
		}
	}
}

func TestEveryOptionOfTheConfigurationArrivesAtRealtime(t *testing.T) {
	setEnv(t, everythingOn())
	cfg, err := config.LoadRealtime()
	if err != nil {
		t.Fatal(err)
	}
	pool, bus := connections(t)
	metrics := prometheus.NewRegistry()
	got := realtimeDependencies(cfg, pool, bus, metrics)
	if n := reflect.TypeOf(got).NumField(); len(given(got)) != n {
		t.Errorf("realtime gets %v, want all %d", given(got), n)
	}
	if got.MaxConnections != 100 || got.PresenceReplicas != 3 || got.Public.Origin() != "https://app.nacho.example" {
		t.Errorf("realtime gets %+v", got)
	}
}
