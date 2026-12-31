package main

import (
	"bytes"
	"context"
	"encoding/base64"
	"maps"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"
	"github.com/prometheus/client_golang/prometheus"

	"github.com/u-nik/nacho-chat/apps/server/internal/api"
	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/media"
	"github.com/u-nik/nacho-chat/apps/server/internal/outbound"
	"github.com/u-nik/nacho-chat/apps/server/internal/ratelimit"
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
		"NACHO_PUSH_HOSTS":             "push.nacho.example",
		"NACHO_RATE_LIMIT_FACTOR":      "2",
		"NACHO_TRUSTED_PROXIES":        "3",
		"NACHO_CAPTCHA_KEY":            "a key of at least sixteen characters",
		"NACHO_SIGN_IN_PASSWORD":       "true",
		"NACHO_SIGN_IN_PROVIDERS": `[{"id":"company","name":"Company","issuer":"https://sso.example.com","clientId":"nacho",` +
			`"emailTrusted":true,"accounts":"all","followSession":true}]`,

		"NACHO_SIGN_IN_PROVIDER_SECRET_COMPANY": "company-secret",

		"NACHO_CALLS_PUBLIC_URL": "https://calls.nacho.example", "NACHO_CALLS_API_URL": "http://127.0.0.1:7880",
		"NACHO_CALLS_API_KEY": "calls-key", "NACHO_CALLS_API_SECRET": "a secret of at least thirty-two characters",
		"NACHO_CALLS_MAX_PARTICIPANTS": "7",
		"NACHO_OPENSEARCH_URL":         "http://127.0.0.1:9200", "NACHO_OPENSEARCH_USER": "nacho", "NACHO_OPENSEARCH_PASSWORD": "search-password",
		"NACHO_MCP_ENABLED":          "true",
		"NACHO_CLIENT_ERROR_REPORTS": "true",
		"NACHO_MCP_APPLICATIONS":     `[{"clientId":"cli","name":"Command line","redirectUris":["http://127.0.0.1/callback"]}]`,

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

// dependenciesOf is what api is put together from with every option on, but for the settings changed.
func dependenciesOf(t *testing.T, changed map[string]string) api.Dependencies {
	t.Helper()
	env := everythingOn()
	maps.Copy(env, changed)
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

// What the installation sets arrives at api: with every option on nothing of its dependencies is left out, and each
// option switched off takes away what it stands for and nothing else.
func TestEveryOptionOfTheConfigurationArrivesAtAPI(t *testing.T) {
	on := dependenciesOf(t, nil)
	all := given(on)
	for field := range reflect.TypeFor[api.Dependencies]().Fields() {
		if !slices.Contains(all, field.Name) {
			t.Errorf("with every option on, api gets no %s", field.Name)
		}
	}
	if on.AppName != "Acme Chat" || on.TrustedProxies != 3 || on.CallPeople != 7 || on.WebDir != "/app/web" ||
		!on.Push.Enabled() || !on.Push.Allowed("https://push.nacho.example/browser") ||
		on.Public.Origin() != "https://app.nacho.example" || on.Store.PublicOrigin() != "https://files.nacho.example" ||
		on.Calls.PublicURL().Host != "calls.nacho.example" || !slices.Equal(on.UploadOrigins, []string{"https://desktop.nacho.example"}) {
		t.Errorf("api gets %+v", on)
	}
	if providers := on.Providers.List(); len(providers) != 1 || providers[0].ID != "company" || providers[0].Name != "Company" ||
		!providers[0].EmailTrusted || providers[0].Accounts != "all" || !providers[0].FollowSession {
		t.Errorf("providers %+v", providers)
	}
	// The tokens of calls carry the key of the installation, signed with its secret.
	grant := media.Grant{Room: "room", Identity: "ada"}
	clock := func() time.Time { return time.Unix(1_800_000_000, 0) }
	token, _, err := on.Calls.WithClock(clock).Token(grant)
	if err != nil {
		t.Fatal(err)
	}
	want, _, err := media.New(media.Config{
		PublicURL: on.Calls.PublicURL(), Key: "calls-key", Secret: "a secret of at least thirty-two characters",
	}).WithClock(clock).Token(grant)
	if err != nil || token != want {
		t.Errorf("a token of the media server %s, want %s (%v)", token, want, err)
	}
	// Twice the messages somebody may send at once by default.
	for n := range 2 * ratelimit.Defaults()[ratelimit.Messages].Burst {
		if ok, _ := on.Limits.Allow(ratelimit.Messages, "ada"); !ok {
			t.Fatalf("message %d is refused, although the installation doubled the limits", n+1)
		}
	}
	if applications := on.Applications; len(applications) != 1 || applications[0].ClientID != "cli" || applications[0].Name != "Command line" || len(applications[0].RedirectURIs) != 1 {
		t.Errorf("applications %+v", applications)
	}

	for name, tc := range map[string]struct {
		value string
		off   []string
	}{
		"NACHO_APP_NAME":              {"", []string{"AppName"}},
		"NACHO_TRUSTED_PROXIES":       {"", []string{"TrustedProxies"}},
		"NACHO_SIGN_IN_PASSWORD":      {"false", []string{"PasswordSignIn"}},
		"NACHO_SIGN_IN_PROVIDERS":     {"", []string{"Providers"}},
		"NACHO_CAPTCHA_KEY":           {"", []string{"Captcha"}},
		"NACHO_LINK_PREVIEWS":         {"false", []string{"LinkPreviews"}},
		"NACHO_OUTBOUND_INTEGRATIONS": {"false", []string{"OutboundIntegrations"}},
		"NACHO_CALLS_PUBLIC_URL":      {"", []string{"Calls", "CallPeople"}},
		"NACHO_OPENSEARCH_URL":        {"", []string{"SearchEngine"}},
		"NACHO_MCP_ENABLED":           {"false", []string{"ConnectedApplications"}},
		"NACHO_CLIENT_ERROR_REPORTS":  {"false", []string{"ClientErrorReports"}},
		"NACHO_MCP_APPLICATIONS":      {"", []string{"Applications"}},
		"NACHO_S3_MANAGE_BUCKET":      {"false", []string{"ManageBucket"}},
		"NACHO_S3_UPLOAD_ORIGINS":     {"", []string{"UploadOrigins"}},
	} {
		t.Run(name, func(t *testing.T) {
			got := given(dependenciesOf(t, map[string]string{name: tc.value}))
			want := slices.DeleteFunc(slices.Clone(all), func(field string) bool { return slices.Contains(tc.off, field) })
			if !slices.Equal(got, want) {
				t.Errorf("api gets %v, want %v", got, want)
			}
		})
	}
}

func TestTheInstallationDecidesHowLongACaptchaHolds(t *testing.T) {
	captcha := dependenciesOf(t, map[string]string{"NACHO_CAPTCHA_EXPIRE_SECONDS": "120"}).Captcha
	if captcha.Lifetime() != 2*time.Minute {
		t.Errorf("a captcha holds for %s, want two minutes", captcha.Lifetime())
	}
}

// Whom api calls for its users is up to the installation, and its own addresses are never among them.
func TestTheInstallationDecidesWhomAPICalls(t *testing.T) {
	allowed := func(address string) func(*testing.T, api.Outbound) bool {
		return func(t *testing.T, calls api.Outbound) bool {
			t.Helper()
			target, err := url.Parse(address)
			if err != nil {
				t.Fatal(err)
			}
			return calls.Allowed(target) == nil
		}
	}
	proxy := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_, _ = w.Write([]byte("through the proxy to " + r.URL.String()))
	}))
	t.Cleanup(proxy.Close)
	// Without the proxy the name leads to this machine, which api refuses before it connects.
	const elsewhere = "http://localhost/x"
	proxied := func(t *testing.T, calls api.Outbound) bool {
		t.Helper()
		target, err := url.Parse(elsewhere)
		if err != nil {
			t.Fatal(err)
		}
		answer, err := calls.Get(context.Background(), outbound.Request{Purpose: "test", URL: target, Limit: 1 << 10})
		return err == nil && string(answer.Body) == "through the proxy to "+elsewhere
	}
	for name, tc := range map[string]struct {
		value string
		asked func(*testing.T, api.Outbound) bool
		// without and with are the answers before and after the installation sets the value.
		without, with bool
	}{
		"NACHO_PUBLIC_URL":              {"https://own.nacho.example", allowed("https://own.nacho.example/"), true, false},
		"NACHO_S3_PUBLIC_URL":           {"https://own.nacho.example", allowed("https://own.nacho.example/"), true, false},
		"NACHO_OUTBOUND_ALLOW_HOSTS":    {"friend.example", allowed("https://hooks.example.com/"), true, false},
		"NACHO_OUTBOUND_DENY_HOSTS":     {"example.com", allowed("https://hooks.example.com/"), true, false},
		"NACHO_OUTBOUND_BLOCKED_RANGES": {"8.8.0.0/16", allowed("https://8.8.8.8/"), true, false},
		"NACHO_OUTBOUND_INTERNAL_HOSTS": {"10.1.2.3", allowed("https://10.1.2.3/"), false, true},
		"NACHO_OUTBOUND_PROXY":          {proxy.URL, proxied, false, true},
	} {
		t.Run(name, func(t *testing.T) {
			if got := tc.asked(t, dependenciesOf(t, nil).Outbound); got != tc.without {
				t.Errorf("without it, api calls: %t, want %t", got, tc.without)
			}
			if got := tc.asked(t, dependenciesOf(t, map[string]string{name: tc.value}).Outbound); got != tc.with {
				t.Errorf("with %s, api calls: %t, want %t", tc.value, got, tc.with)
			}
		})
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
