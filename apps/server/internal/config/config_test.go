package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
)

var validKey = base64.StdEncoding.EncodeToString(make([]byte, 32))

func setAPIEnv(t *testing.T, overrides map[string]string) {
	t.Helper()
	env := map[string]string{
		"NACHO_DB_HOST":       "db",
		"NACHO_DB_NAME":       "nacho",
		"NACHO_DB_USER":       "nacho_app",
		"NACHO_DB_PASSWORD":   "database-password",
		"NACHO_PUBLIC_URL":    "https://app.nacho.example",
		"NACHO_NATS_URL":      "nats://nats:4222",
		"NACHO_SECRET_KEYS":   validKey,
		"NACHO_WEB_DIR":       "/app/web",
		"NACHO_SMTP_HOST":     "smtp.nacho.example",
		"NACHO_MAIL_FROM":     "no-reply@nacho.example",
		"NACHO_S3_ENDPOINT":   "http://nacho-object-store:9000",
		"NACHO_S3_PUBLIC_URL": "https://files.nacho.example",
		"NACHO_S3_BUCKET":     "nacho-files",
		"NACHO_S3_ACCESS_KEY": "object-store-key",
		"NACHO_S3_SECRET_KEY": "object-store-secret",
		// Defaults apply when these are unset; an empty value counts as unset.
		"NACHO_DB_PORT": "", "NACHO_DB_SSLMODE": "", "NACHO_DB_POOL_SIZE": "", "NACHO_DB_CONNECT_TIMEOUT": "",
		"NACHO_DB_STATEMENT_TIMEOUT": "", "NACHO_DB_LOCK_TIMEOUT": "", "NACHO_DB_IDLE_IN_TRANSACTION_TIMEOUT": "",
		"NACHO_MIGRATE_DB_LOCK_TIMEOUT": "", "NACHO_LOG_LEVEL": "", "NACHO_HTTP_ADDR": "", "NACHO_INTERNAL_ADDR": "",
		"NACHO_SMTP_PORT": "", "NACHO_SMTP_SECURITY": "", "NACHO_SMTP_USER": "", "NACHO_SMTP_PASSWORD": "", "NACHO_MAIL_FROM_NAME": "",
		"NACHO_S3_REGION": "", "NACHO_S3_MANAGE_BUCKET": "", "NACHO_PUSH_VAPID_PRIVATE_KEY": "", "NACHO_PUSH_HOSTS": "",
		"NACHO_CLAMD_ADDRESS": "", "NACHO_RATE_LIMIT_FACTOR": "", "NACHO_TRUSTED_PROXIES": "", "NACHO_TRACES_ENDPOINT": "", "NACHO_TRACES_SAMPLE_RATIO": "",
		"NACHO_MEMORY_LIMIT": "", "NACHO_REALTIME_MAX_CONNECTIONS": "", "NACHO_REGISTRATION": "",
		"NACHO_REGISTRATION_DOMAINS": "", "NACHO_SPACE_CREATION": "", "NACHO_APP_NAME": "", "NACHO_PLATFORM_ADMINS": "",
		"NACHO_CAPTCHA_KEY": "", "NACHO_CAPTCHA_COMPLEXITY": "", "NACHO_CAPTCHA_EXPIRE_SECONDS": "",
		"NACHO_SIGN_IN_PASSWORD": "", "NACHO_SIGN_IN_PROVIDERS": "",
		"NACHO_CALLS_PUBLIC_URL": "", "NACHO_CALLS_API_URL": "", "NACHO_CALLS_API_KEY": "", "NACHO_CALLS_API_SECRET": "",
		"NACHO_CALLS_MAX_PARTICIPANTS": "", "NACHO_MCP_ENABLED": "", "NACHO_MCP_APPLICATIONS": "",
		"NACHO_NATS_USER": "", "NACHO_NATS_PASSWORD": "", "NACHO_NATS_CREDENTIALS": "",
		"NACHO_CLIENT_ERROR_REPORTS": "",
		"NACHO_OPENSEARCH_URL":       "", "NACHO_OPENSEARCH_USER": "", "NACHO_OPENSEARCH_PASSWORD": "", "NACHO_OPENSEARCH_INDEX_PREFIX": "",
	}
	for name, value := range overrides {
		env[name] = value
	}
	for name, value := range env {
		t.Setenv(name, value)
	}
}

func TestLoadAPI(t *testing.T) {
	setAPIEnv(t, nil)
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatalf("LoadAPI: %v", err)
	}
	if cfg.Database.Port != 5432 || cfg.Database.SSLMode != "require" {
		t.Errorf("database defaults = port %d, sslmode %q", cfg.Database.Port, cfg.Database.SSLMode)
	}
	if cfg.HTTPAddr != ":8080" || cfg.InternalAddr != ":9090" {
		t.Errorf("address defaults = %q, %q", cfg.HTTPAddr, cfg.InternalAddr)
	}
	if got := cfg.PublicURL.String(); got != "https://app.nacho.example" {
		t.Errorf("PublicURL = %q", got)
	}
	if len(cfg.SecretKeys) != 1 || len(cfg.SecretKeys[0]) != 32 {
		t.Errorf("SecretKeys = %d keys", len(cfg.SecretKeys))
	}
}

// Everything that is wrong is reported at once, by name, and no value appears in the message.
func TestLoadAPIReportsAllProblemsWithoutValues(t *testing.T) {
	setAPIEnv(t, map[string]string{
		"NACHO_DB_PASSWORD":   "",
		"NACHO_S3_SECRET_KEY": "",
		"NACHO_PUBLIC_URL":    "http://app.nacho.example",
		"NACHO_SECRET_KEYS":   "c2VjcmV0LWJ1dC10b28tc2hvcnQ=",
		"NACHO_DB_PORT":       "70000",
		"NACHO_DB_SSLMODE":    "prefer",
		"NACHO_LOG_LEVEL":     "loud",
	})
	_, err := LoadAPI()
	if err == nil {
		t.Fatal("LoadAPI accepted an invalid configuration")
	}
	message := err.Error()
	for _, name := range []string{
		"NACHO_DB_PASSWORD", "NACHO_S3_SECRET_KEY", "NACHO_PUBLIC_URL", "NACHO_SECRET_KEYS", "NACHO_DB_PORT",
		"NACHO_DB_SSLMODE", "NACHO_LOG_LEVEL",
	} {
		if !strings.Contains(message, name) {
			t.Errorf("message does not name %s: %s", name, message)
		}
	}
	for _, value := range []string{"c2VjcmV0LWJ1dC10b28tc2hvcnQ=", "object-store-secret", "database-password"} {
		if strings.Contains(message, value) {
			t.Errorf("message contains a configured value: %s", message)
		}
	}
}

func TestPublicURLMustBeHTTPSOriginOnly(t *testing.T) {
	for _, raw := range []string{
		"http://app.nacho.example", "app.nacho.example", "https://", "https://app.nacho.example/app",
		"https://app.nacho.example?x=1", "https://app.nacho.example#x", "https://user@app.nacho.example",
		// Browsers send the origin in lower case and without the default port; these would never match.
		"https://App.Nacho.Example", "https://app.nacho.example:443", "https://app.nacho.example:",
	} {
		setAPIEnv(t, map[string]string{"NACHO_PUBLIC_URL": raw})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_PUBLIC_URL") {
			t.Errorf("NACHO_PUBLIC_URL=%q: err = %v, want it rejected", raw, err)
		}
	}
	setAPIEnv(t, map[string]string{"NACHO_PUBLIC_URL": "https://app.nacho.localhost:8443/"})
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatalf("trailing slash and port: %v", err)
	}
	if got := cfg.PublicURL.String(); got != "https://app.nacho.localhost:8443" {
		t.Errorf("PublicURL = %q", got)
	}
}

func TestSecretKeys(t *testing.T) {
	second := base64.StdEncoding.EncodeToString([]byte(strings.Repeat("k", 32)))
	setAPIEnv(t, map[string]string{"NACHO_SECRET_KEYS": validKey + ", " + second})
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatalf("two keys: %v", err)
	}
	if len(cfg.SecretKeys) != 2 || string(cfg.SecretKeys[1]) != strings.Repeat("k", 32) {
		t.Errorf("SecretKeys = %d keys, order not kept", len(cfg.SecretKeys))
	}

	for _, raw := range []string{"not base64", validKey + ",", base64.StdEncoding.EncodeToString(make([]byte, 16))} {
		setAPIEnv(t, map[string]string{"NACHO_SECRET_KEYS": raw})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_SECRET_KEYS") {
			t.Errorf("NACHO_SECRET_KEYS with invalid value: err = %v", err)
		}
	}
}

// The object store is one bucket behind two addresses: the one the roles reach it under, and the one
// browsers are sent to.
func TestObjectStoreConfiguration(t *testing.T) {
	setAPIEnv(t, nil)
	cfg, err := LoadAPI()
	if err != nil {
		t.Fatalf("LoadAPI: %v", err)
	}
	store := cfg.ObjectStore
	if store.Endpoint.String() != "http://nacho-object-store:9000" || store.PublicURL.String() != "https://files.nacho.example" {
		t.Errorf("addresses = %s, %s", store.Endpoint, store.PublicURL)
	}
	if store.Region != "us-east-1" || store.Bucket != "nacho-files" || store.ManageBucket {
		t.Errorf("defaults = region %q, bucket %q, manage %v", store.Region, store.Bucket, store.ManageBucket)
	}
	if store.AccessKey != "object-store-key" || store.SecretKey != "object-store-secret" {
		t.Error("the keys of the object store are not read")
	}

	setAPIEnv(t, map[string]string{"NACHO_S3_PUBLIC_URL": "https://files.nacho.localhost:8443/", "NACHO_S3_MANAGE_BUCKET": "true", "NACHO_S3_REGION": "eu-central-1"})
	cfg, err = LoadAPI()
	if err != nil || cfg.ObjectStore.PublicURL.String() != "https://files.nacho.localhost:8443" || !cfg.ObjectStore.ManageBucket || cfg.ObjectStore.Region != "eu-central-1" {
		t.Errorf("with port, managed bucket and region: %+v, %v", cfg.ObjectStore, err)
	}

	if len(cfg.ObjectStore.UploadOrigins) != 0 {
		t.Errorf("upload origins = %v, want none unless named", cfg.ObjectStore.UploadOrigins)
	}
	setAPIEnv(t, map[string]string{"NACHO_S3_UPLOAD_ORIGINS": "https://app.nacho.localhost:5173,https://other.example"})
	cfg, err = LoadAPI()
	if err != nil || !slices.Equal(cfg.ObjectStore.UploadOrigins, []string{"https://app.nacho.localhost:5173", "https://other.example"}) {
		t.Errorf("upload origins = %v, %v", cfg.ObjectStore.UploadOrigins, err)
	}

	for name, values := range map[string][]string{
		// Browsers load from there into pages served over HTTPS, and a signature covers the host as sent.
		"NACHO_S3_PUBLIC_URL":    {"http://files.nacho.example", "files.nacho.example", "https://files.nacho.example/bucket", "https://Files.Nacho.Example", "https://files.nacho.example:443", "https://key@files.nacho.example"},
		"NACHO_S3_ENDPOINT":      {"nacho-object-store:9000", "ftp://nacho-object-store", "http://nacho-object-store:80", "http://nacho-object-store:9000/bucket"},
		"NACHO_S3_BUCKET":        {"nacho/files", "nacho files", ""},
		"NACHO_S3_MANAGE_BUCKET": {"yes", "1"},
		// An origin is what a browser sends: scheme and host, nothing after it.
		"NACHO_S3_UPLOAD_ORIGINS": {"app.nacho.localhost:5173", "http://app.nacho.localhost:5173", "https://app.nacho.localhost:5173/", "https://App.Nacho.Localhost", "https://a.example, https://b.example", "*"},
		"NACHO_S3_ACCESS_KEY":     {""},
		"NACHO_S3_SECRET_KEY":     {""},
	} {
		for _, value := range values {
			setAPIEnv(t, map[string]string{name: value})
			_, err := LoadAPI()
			if err == nil || !strings.Contains(err.Error(), name) {
				t.Errorf("%s=%q: err = %v, want it rejected", name, value, err)
			}
			if err != nil && strings.Contains(err.Error(), "object-store-secret") {
				t.Errorf("the message contains the secret key: %v", err)
			}
		}
	}
}

// worker ends sessions at identity providers, sends e-mails and works on uploaded files: it needs the keys, the mail
// server, the public address its links start at, the object store and NATS, over which it
// tells browsers what became of a file, but not the web client.
func TestLoadWorker(t *testing.T) {
	setAPIEnv(t, map[string]string{"NACHO_WEB_DIR": ""})
	cfg, err := LoadWorker()
	if err != nil {
		t.Fatalf("LoadWorker: %v", err)
	}
	if len(cfg.SecretKeys) != 1 {
		t.Errorf("worker configuration lacks the keys")
	}
	if cfg.PublicURL == nil || cfg.PublicURL.String() != "https://app.nacho.example" {
		t.Errorf("PublicURL = %v", cfg.PublicURL)
	}
	want := Mail{Host: "smtp.nacho.example", Port: 587, Security: "starttls", From: "no-reply@nacho.example", FromName: "Nacho"}
	if cfg.Mail != want {
		t.Errorf("Mail = %+v, want the defaults %+v", cfg.Mail, want)
	}

	if cfg.NATS.URL != "nats://nats:4222" || cfg.ObjectStore.Bucket != "nacho-files" || cfg.ObjectStore.Endpoint == nil {
		t.Errorf("worker configuration lacks NATS or the object store")
	}

	setAPIEnv(t, map[string]string{
		"NACHO_SECRET_KEYS": "", "NACHO_SMTP_HOST": "", "NACHO_MAIL_FROM": "", "NACHO_NATS_URL": "", "NACHO_S3_ENDPOINT": "",
	})
	_, err = LoadWorker()
	for _, name := range []string{
		"NACHO_SECRET_KEYS", "NACHO_SMTP_HOST", "NACHO_MAIL_FROM", "NACHO_NATS_URL", "NACHO_S3_ENDPOINT",
	} {
		if err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("err = %v, want the missing %s named", err, name)
		}
	}
}

// The scanner is optional: without it worker releases every file as not checked.
func TestClamdAddress(t *testing.T) {
	setAPIEnv(t, nil)
	if cfg, err := LoadWorker(); err != nil || cfg.ClamdAddress != "" {
		t.Errorf("without an address: %q, %v", cfg.ClamdAddress, err)
	}
	setAPIEnv(t, map[string]string{"NACHO_CLAMD_ADDRESS": "nacho-clamd:3310"})
	if cfg, err := LoadWorker(); err != nil || cfg.ClamdAddress != "nacho-clamd:3310" {
		t.Errorf("with an address: %q, %v", cfg.ClamdAddress, err)
	}
	for _, value := range []string{"nacho-clamd", ":3310", "nacho-clamd:clamd", "nacho-clamd:0", "nacho-clamd:70000", "tcp://nacho-clamd:3310"} {
		setAPIEnv(t, map[string]string{"NACHO_CLAMD_ADDRESS": value})
		if _, err := LoadWorker(); err == nil || !strings.Contains(err.Error(), "NACHO_CLAMD_ADDRESS") {
			t.Errorf("%q: err = %v", value, err)
		}
	}
}

// Traces are off without an endpoint; with one, a tenth of the requests and jobs start a trace unless the
// ratio says otherwise. Every role reads the same two values.
func TestTracesConfiguration(t *testing.T) {
	setAPIEnv(t, nil)
	if cfg, err := LoadAPI(); err != nil || cfg.Traces.Endpoint != nil || cfg.Traces.SampleRatio != 0.1 {
		t.Errorf("without an endpoint: %+v, %v", cfg.Traces, err)
	}
	setAPIEnv(t, map[string]string{"NACHO_TRACES_ENDPOINT": "http://tempo.monitoring:4318", "NACHO_TRACES_SAMPLE_RATIO": "1"})
	worker, err := LoadWorker()
	if err != nil || worker.Traces.Endpoint.String() != "http://tempo.monitoring:4318" || worker.Traces.SampleRatio != 1 {
		t.Errorf("worker with an endpoint: %+v, %v", worker.Traces, err)
	}
	if realtime, err := LoadRealtime(); err != nil || realtime.Traces.Endpoint == nil {
		t.Errorf("realtime with an endpoint: %+v, %v", realtime.Traces, err)
	}
	for name, value := range map[string]string{
		"NACHO_TRACES_ENDPOINT":     "tempo.monitoring:4318",
		"NACHO_TRACES_SAMPLE_RATIO": "1.5",
	} {
		setAPIEnv(t, map[string]string{name: value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s=%q: err = %v", name, value, err)
		}
	}
	for _, value := range []string{"-0.1", "NaN", "all"} {
		setAPIEnv(t, map[string]string{"NACHO_TRACES_SAMPLE_RATIO": value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_TRACES_SAMPLE_RATIO") {
			t.Errorf("%q: err = %v", value, err)
		}
	}
	for _, value := range []string{"http://tempo.monitoring:4318/v1/traces", "http://user:pass@tempo:4318", "grpc://tempo:4317"} {
		setAPIEnv(t, map[string]string{"NACHO_TRACES_ENDPOINT": value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_TRACES_ENDPOINT") {
			t.Errorf("%q: err = %v", value, err)
		}
	}
}

// The rate limits are as they are unless a whole number from 1 to 1000 multiplies them.
func TestRateLimitFactor(t *testing.T) {
	setAPIEnv(t, nil)
	if cfg, err := LoadAPI(); err != nil || cfg.RateLimitFactor != 1 {
		t.Errorf("without a factor: %d, %v", cfg.RateLimitFactor, err)
	}
	for value, want := range map[string]int{"1": 1, "20": 20, "1000": 1000} {
		setAPIEnv(t, map[string]string{"NACHO_RATE_LIMIT_FACTOR": value})
		if cfg, err := LoadAPI(); err != nil || cfg.RateLimitFactor != want {
			t.Errorf("%q: %d, %v", value, cfg.RateLimitFactor, err)
		}
	}
	for _, value := range []string{"0", "-1", "1001", "2.5", "many"} {
		setAPIEnv(t, map[string]string{"NACHO_RATE_LIMIT_FACTOR": value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_RATE_LIMIT_FACTOR") {
			t.Errorf("%q: err = %v", value, err)
		}
	}
}

// An installation names no proxies unless it says how many there are, up to ten.
func TestTrustedProxies(t *testing.T) {
	for value, want := range map[string]int{"": 0, "0": 0, "1": 1, "10": 10} {
		setAPIEnv(t, map[string]string{"NACHO_TRUSTED_PROXIES": value})
		if cfg, err := LoadAPI(); err != nil || cfg.TrustedProxies != want {
			t.Errorf("%q: %d, %v", value, cfg.TrustedProxies, err)
		}
	}
	for _, value := range []string{"-1", "11", "1.5", "10.0.0.0/8"} {
		setAPIEnv(t, map[string]string{"NACHO_TRUSTED_PROXIES": value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_TRUSTED_PROXIES") {
			t.Errorf("%q: err = %v", value, err)
		}
	}
}

// Without a name of its own, the installation's app keeps the product name of the build; a name of its own is one
// line that fits under an icon.
func TestAppName(t *testing.T) {
	setAPIEnv(t, nil)
	if cfg, err := LoadAPI(); err != nil || cfg.AppName != "" {
		t.Errorf("without a name: %q, %v", cfg.AppName, err)
	}
	for _, value := range []string{"Acme Chat", "Ñacho Büro", "チャット", strings.Repeat("é", 40)} {
		setAPIEnv(t, map[string]string{"NACHO_APP_NAME": value})
		if cfg, err := LoadAPI(); err != nil || cfg.AppName != value {
			t.Errorf("%q: %q, %v", value, cfg.AppName, err)
		}
	}
	invalid := []string{
		" Acme", "Acme ", "Acme\nChat", "Acme\tChat", strings.Repeat("a", 41), "\xff",
		// Spaces beyond ASCII at either end, and a line separator: the chart's schema refuses them as well.
		"\u00a0Acme", "Acme\u3000", "Acme\u2028Chat", "Acme\u0085",
	}
	for _, value := range invalid {
		setAPIEnv(t, map[string]string{"NACHO_APP_NAME": value})
		cfg, err := LoadAPI()
		if err == nil || !strings.Contains(err.Error(), "NACHO_APP_NAME") || cfg.AppName != "" {
			t.Errorf("%q: %q, err = %v", value, cfg.AppName, err)
		}
		if err != nil && value != "" && strings.Contains(err.Error(), value) {
			t.Errorf("%q: the message repeats the value", value)
		}
	}
}

// Without settings, everybody registers and every account creates Spaces; api and worker read the same.
func TestInstallationDefaults(t *testing.T) {
	setAPIEnv(t, nil)
	api, err := LoadAPI()
	if err != nil {
		t.Fatalf("LoadAPI: %v", err)
	}
	worker, err := LoadWorker()
	if err != nil {
		t.Fatalf("LoadWorker: %v", err)
	}
	want := installation.Settings{
		Registration:  installation.Registration{Mode: installation.RegistrationOpen},
		SpaceCreation: installation.SpaceCreationEveryone,
	}
	for role, got := range map[string]installation.Settings{"api": api.Installation, "worker": worker.Installation} {
		if got.Registration.Mode != want.Registration.Mode || got.Registration.Domains != nil || got.SpaceCreation != want.SpaceCreation {
			t.Errorf("%s: %+v, want %+v", role, got, want)
		}
	}
}

func TestRegistration(t *testing.T) {
	for _, mode := range []installation.RegistrationMode{installation.RegistrationOpen, installation.RegistrationOff} {
		setAPIEnv(t, map[string]string{"NACHO_REGISTRATION": string(mode)})
		cfg, err := LoadAPI()
		if err != nil || cfg.Installation.Registration.Mode != mode || cfg.Installation.Registration.Domains != nil {
			t.Errorf("%s: %+v, %v", mode, cfg.Installation.Registration, err)
		}
	}
	// Each entry is trimmed and lowered; punycode stands for the other scripts.
	setAPIEnv(t, map[string]string{
		"NACHO_REGISTRATION":         "domains",
		"NACHO_REGISTRATION_DOMAINS": " Example.COM,example.org , xn--bcher-kva.example,a-b.c1.example",
	})
	cfg, err := LoadWorker()
	if err != nil {
		t.Fatalf("domains: %v", err)
	}
	want := []string{"example.com", "example.org", "xn--bcher-kva.example", "a-b.c1.example"}
	if got := cfg.Installation.Registration; got.Mode != installation.RegistrationDomains || !slices.Equal(got.Domains, want) {
		t.Errorf("domains: %+v, want %v", got, want)
	}

	for _, tc := range []struct {
		name    string
		env     map[string]string
		problem string
	}{
		{"unknown mode", map[string]string{"NACHO_REGISTRATION": "invite-only"}, "NACHO_REGISTRATION:"},
		{"mode in upper case", map[string]string{"NACHO_REGISTRATION": "Open"}, "NACHO_REGISTRATION:"},
		{"domains without a list", map[string]string{"NACHO_REGISTRATION": "domains"}, "NACHO_REGISTRATION_DOMAINS"},
		{"list without domains", map[string]string{"NACHO_REGISTRATION_DOMAINS": "example.com"}, "NACHO_REGISTRATION_DOMAINS"},
		{"list while off", map[string]string{"NACHO_REGISTRATION": "off", "NACHO_REGISTRATION_DOMAINS": "example.com"}, "NACHO_REGISTRATION_DOMAINS"},
	} {
		setAPIEnv(t, tc.env)
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), tc.problem) {
			t.Errorf("%s: err = %v", tc.name, err)
		}
	}
	for _, list := range []string{
		"example", "example.com,", ",example.com", "example.com,,example.org", "exa mple.com", "example..com", ".example.com",
		"-example.com", "example-.com", "bücher.example", "example.com.", "ada@example.com", "*.example.com",
		"https://example.com", "10.0.0.1", "example.com,EXAMPLE.com", strings.Repeat("a", 64) + ".example",
		strings.Repeat(strings.Repeat("a", 60)+".", 5) + "example",
	} {
		setAPIEnv(t, map[string]string{"NACHO_REGISTRATION": "domains", "NACHO_REGISTRATION_DOMAINS": list})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_REGISTRATION_DOMAINS") {
			t.Errorf("%q: err = %v", list, err)
		}
	}
	// The message says which entry is wrong.
	setAPIEnv(t, map[string]string{"NACHO_REGISTRATION": "domains", "NACHO_REGISTRATION_DOMAINS": "example.com,example"})
	if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "entry 2") {
		t.Errorf("second entry wrong: err = %v", err)
	}
}

func TestSpaceCreation(t *testing.T) {
	for _, setting := range []installation.SpaceCreation{installation.SpaceCreationEveryone, installation.SpaceCreationPlatformAdmins} {
		setAPIEnv(t, map[string]string{"NACHO_SPACE_CREATION": string(setting)})
		if cfg, err := LoadAPI(); err != nil || cfg.Installation.SpaceCreation != setting {
			t.Errorf("%s: %q, %v", setting, cfg.Installation.SpaceCreation, err)
		}
	}
	for _, value := range []string{"admins", "platform-admin", "Everyone", "nobody"} {
		setAPIEnv(t, map[string]string{"NACHO_SPACE_CREATION": value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_SPACE_CREATION") {
			t.Errorf("%q: err = %v", value, err)
		}
	}
}

// The platform admins are a list of addresses in the values (docs/specification.md 5.3): read in lower case, each
// once, only bare addresses.
func TestPlatformAdmins(t *testing.T) {
	setAPIEnv(t, nil)
	if cfg, err := LoadAPI(); err != nil || cfg.Installation.PlatformAdmins != nil {
		t.Fatalf("without the variable: %v, %v", cfg.Installation.PlatformAdmins, err)
	}
	setAPIEnv(t, map[string]string{"NACHO_PLATFORM_ADMINS": " Ada@Example.com, ops@nacho.example "})
	cfg, err := LoadAPI()
	if err != nil || !slices.Equal(cfg.Installation.PlatformAdmins, installation.PlatformAdmins{"ada@example.com", "ops@nacho.example"}) {
		t.Fatalf("two addresses: %v, %v", cfg.Installation.PlatformAdmins, err)
	}
	if !cfg.Installation.PlatformAdmins.Includes("ADA@example.com") {
		t.Error("an address in another case is not included")
	}
	// An entry that repeats another in another case counts once, as the chart's schema lets it through.
	setAPIEnv(t, map[string]string{"NACHO_PLATFORM_ADMINS": "ada@example.com,ADA@example.com"})
	if cfg, err := LoadAPI(); err != nil || !slices.Equal(cfg.Installation.PlatformAdmins, installation.PlatformAdmins{"ada@example.com"}) {
		t.Errorf("a repeat in another case: %v, %v", cfg.Installation.PlatformAdmins, err)
	}
	for value, entry := range map[string]string{
		"ada@example.com,":                     "entry 2",
		"Ada <ada@example.com>":                "entry 1",
		"example.com":                          "entry 1",
		"ada@example":                          "entry 1",
		"ada@example..com":                     "entry 1",
		"ada@example.com.":                     "entry 1",
		"ada@example.com,bob@example.com,nope": "entry 3",
	} {
		setAPIEnv(t, map[string]string{"NACHO_PLATFORM_ADMINS": value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_PLATFORM_ADMINS") || !strings.Contains(err.Error(), entry) {
			t.Errorf("%q: err = %v, want %s", value, err, entry)
		}
	}
	many := strings.Repeat("a@example.com,", maxPlatformAdmins) + "b@example.com"
	setAPIEnv(t, map[string]string{"NACHO_PLATFORM_ADMINS": many})
	if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "at most") {
		t.Errorf("too many: err = %v", err)
	}
}

// Web Push is optional: without a key the environment offers none. api and worker read the same key.
func TestPushConfiguration(t *testing.T) {
	setAPIEnv(t, nil)
	cfg, err := LoadAPI()
	if err != nil || cfg.Push.PrivateKey != nil || cfg.Push.Hosts != nil {
		t.Errorf("without a key: Push = %d bytes and %v, %v", len(cfg.Push.PrivateKey), cfg.Push.Hosts, err)
	}

	raw := []byte(strings.Repeat("k", 32))
	for _, encoded := range []string{base64.RawURLEncoding.EncodeToString(raw), base64.URLEncoding.EncodeToString(raw)} {
		setAPIEnv(t, map[string]string{"NACHO_PUSH_VAPID_PRIVATE_KEY": encoded, "NACHO_PUSH_HOSTS": "push.example,other.example"})
		api, err := LoadAPI()
		if err != nil || string(api.Push.PrivateKey) != string(raw) || !slices.Equal(api.Push.Hosts, []string{"push.example", "other.example"}) {
			t.Errorf("LoadAPI: Push = %d bytes and %v, %v", len(api.Push.PrivateKey), api.Push.Hosts, err)
		}
		worker, err := LoadWorker()
		if err != nil || string(worker.Push.PrivateKey) != string(raw) || len(worker.Push.Hosts) != 2 {
			t.Errorf("LoadWorker: Push = %d bytes and %v, %v", len(worker.Push.PrivateKey), worker.Push.Hosts, err)
		}
	}

	for name, values := range map[string][]string{
		"NACHO_PUSH_VAPID_PRIVATE_KEY": {"not base64!", base64.RawURLEncoding.EncodeToString(make([]byte, 16)), base64.StdEncoding.EncodeToString([]byte(strings.Repeat("\xff", 32)))},
		"NACHO_PUSH_HOSTS":             {"https://push.example", "push.example:443", "push.example/path", "Push.Example", "localhost", "*.example", "a.example, b.example"},
	} {
		for _, value := range values {
			setAPIEnv(t, map[string]string{name: value})
			if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), name) {
				t.Errorf("%s = %q: err = %v", name, value, err)
			}
		}
	}
}

func TestMailConfiguration(t *testing.T) {
	setAPIEnv(t, map[string]string{
		"NACHO_SMTP_PORT": "465", "NACHO_SMTP_SECURITY": "tls", "NACHO_SMTP_USER": "mailer",
		"NACHO_SMTP_PASSWORD": "smtp-password", "NACHO_MAIL_FROM_NAME": "Nacho Test",
	})
	cfg, err := LoadWorker()
	if err != nil {
		t.Fatalf("LoadWorker: %v", err)
	}
	want := Mail{
		Host: "smtp.nacho.example", Port: 465, Security: "tls", User: "mailer", Password: "smtp-password",
		From: "no-reply@nacho.example", FromName: "Nacho Test",
	}
	if cfg.Mail != want {
		t.Errorf("Mail = %+v, want %+v", cfg.Mail, want)
	}

	for name, overrides := range map[string]map[string]string{
		"NACHO_SMTP_PORT":      {"NACHO_SMTP_PORT": "0"},
		"NACHO_SMTP_SECURITY":  {"NACHO_SMTP_SECURITY": "ssl"},
		"NACHO_SMTP_USER":      {"NACHO_SMTP_USER": "mailer"},
		"NACHO_MAIL_FROM":      {"NACHO_MAIL_FROM": "Nacho <no-reply@nacho.example>"},
		"NACHO_MAIL_FROM_NAME": {"NACHO_MAIL_FROM_NAME": "Nacho\r\nBcc: eve@example.com"},
	} {
		setAPIEnv(t, overrides)
		if _, err := LoadWorker(); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%v: err = %v, want %s rejected", overrides, err, name)
		}
	}
	// A password over a connection without TLS is refused at start, not at the first e-mail.
	setAPIEnv(t, map[string]string{"NACHO_SMTP_SECURITY": "none", "NACHO_SMTP_USER": "mailer", "NACHO_SMTP_PASSWORD": "smtp-password"})
	_, err = LoadWorker()
	if err == nil || !strings.Contains(err.Error(), "NACHO_SMTP_SECURITY") || strings.Contains(err.Error(), "smtp-password") {
		t.Errorf("err = %v, want the unprotected password refused without printing it", err)
	}
}

// The store for presence lies on all nodes of NATS, and NATS spreads a stream over one, three or five.
func TestLoadRealtimeTakesTheNumberOfNodesOfNATS(t *testing.T) {
	setAPIEnv(t, map[string]string{"NACHO_NATS_REPLICAS": ""})
	cfg, err := LoadRealtime()
	if err != nil || cfg.NATSReplicas != 1 {
		t.Fatalf("without a number: %d nodes, %v; want 1", cfg.NATSReplicas, err)
	}
	t.Setenv("NACHO_NATS_REPLICAS", "3")
	if cfg, err = LoadRealtime(); err != nil || cfg.NATSReplicas != 3 {
		t.Fatalf("with 3: %d nodes, %v", cfg.NATSReplicas, err)
	}
	for _, wrong := range []string{"0", "2", "4", "33", "three"} {
		t.Setenv("NACHO_NATS_REPLICAS", wrong)
		if _, err := LoadRealtime(); err == nil || !strings.Contains(err.Error(), "NACHO_NATS_REPLICAS") {
			t.Errorf("with %q: %v, want the variable named as invalid", wrong, err)
		}
	}
}

// natsCredentials has the shape of a credentials file of NATS, with nothing in it that signs in anywhere.
const natsCredentials = "-----BEGIN NATS USER JWT-----\ntoken\n------END NATS USER JWT------\n" +
	"-----BEGIN USER NKEY SEED-----\nnats-seed\n------END USER NKEY SEED------\n"

// Every role takes the same credentials for NATS: a user with a password, a credentials file, or none.
func TestNATSCredentials(t *testing.T) {
	for _, want := range []NATS{
		{URL: "nats://nats:4222"},
		{URL: "nats://nats:4222", User: "nacho", Password: "nats-password"},
		{URL: "tls://nats.example:4222", Credentials: natsCredentials},
		{URL: "tls://a.example:4222,b.example:4222, tls://c.example", User: "nacho", Password: "nats-password"},
	} {
		setAPIEnv(t, map[string]string{
			"NACHO_NATS_URL": want.URL, "NACHO_NATS_USER": want.User, "NACHO_NATS_PASSWORD": want.Password,
			"NACHO_NATS_CREDENTIALS": want.Credentials,
		})
		api, apiErr := LoadAPI()
		realtime, realtimeErr := LoadRealtime()
		worker, workerErr := LoadWorker()
		if err := errors.Join(apiErr, realtimeErr, workerErr); err != nil {
			t.Fatalf("%s: %v", want, err)
		}
		if api.NATS != want || realtime.NATS != want || worker.NATS != want {
			t.Errorf("%s: a role does not take the address and the credentials as they are set", want)
		}
	}
}

func TestNATSCredentialsAreRefusedWithoutTheirValues(t *testing.T) {
	for _, c := range []struct {
		problem string
		env     map[string]string
		// variable is the one the message names.
		variable string
	}{
		{"credentials in the address", map[string]string{"NACHO_NATS_URL": "nats://nacho:nats-password@nats:4222"}, "NACHO_NATS_URL"},
		{"credentials in a later address", map[string]string{"NACHO_NATS_URL": "nats://a:4222,nacho:nats-password@b:4222"}, "NACHO_NATS_URL"},
		{"another scheme", map[string]string{"NACHO_NATS_URL": "https://nats:4222"}, "NACHO_NATS_URL"},
		{"no scheme", map[string]string{"NACHO_NATS_URL": "nats:4222"}, "NACHO_NATS_URL"},
		{"no host", map[string]string{"NACHO_NATS_URL": "tls://:4222"}, "NACHO_NATS_URL"},
		{"an empty entry", map[string]string{"NACHO_NATS_URL": "nats://nats:4222,"}, "NACHO_NATS_URL"},
		{"a user without a password", map[string]string{"NACHO_NATS_USER": "nats-user"}, "NACHO_NATS_USER"},
		{"a password without a user", map[string]string{"NACHO_NATS_PASSWORD": "nats-password"}, "NACHO_NATS_USER"},
		{"a file that is none", map[string]string{"NACHO_NATS_CREDENTIALS": "nats-seed"}, "NACHO_NATS_CREDENTIALS"},
		{"a file and a user", map[string]string{
			"NACHO_NATS_CREDENTIALS": natsCredentials, "NACHO_NATS_USER": "nats-user", "NACHO_NATS_PASSWORD": "nats-password",
		}, "NACHO_NATS_CREDENTIALS"},
	} {
		t.Run(c.problem, func(t *testing.T) {
			setAPIEnv(t, c.env)
			_, err := LoadAPI()
			if err == nil || !strings.Contains(err.Error(), c.variable) {
				t.Fatalf("err = %v, want %s named as invalid", err, c.variable)
			}
			for _, value := range []string{"nats-password", "nats-user", "nats-seed"} {
				if strings.Contains(err.Error(), value) {
					t.Errorf("the message contains a configured value: %v", err)
				}
			}
		})
	}
}

// realtime holds as many connections as it is told, or any number; every role learns the memory limit of
// its container, in bytes as Kubernetes gives it.
func TestLoadRealtimeTakesItsLimits(t *testing.T) {
	setAPIEnv(t, nil)
	cfg, err := LoadRealtime()
	if err != nil || cfg.MaxConnections != 0 || cfg.MemoryLimit != 0 {
		t.Fatalf("without limits: %d connections, %d bytes, %v; want 0 and 0", cfg.MaxConnections, cfg.MemoryLimit, err)
	}
	t.Setenv("NACHO_REALTIME_MAX_CONNECTIONS", "5000")
	t.Setenv("NACHO_MEMORY_LIMIT", "1073741824")
	if cfg, err = LoadRealtime(); err != nil || cfg.MaxConnections != 5000 || cfg.MemoryLimit != 1<<30 {
		t.Fatalf("with limits: %d connections, %d bytes, %v", cfg.MaxConnections, cfg.MemoryLimit, err)
	}
	for _, name := range []string{"NACHO_REALTIME_MAX_CONNECTIONS", "NACHO_MEMORY_LIMIT"} {
		for _, wrong := range []string{"-1", "1Gi", "many"} {
			t.Setenv(name, wrong)
			if _, err := LoadRealtime(); err == nil || !strings.Contains(err.Error(), name) {
				t.Errorf("%s=%q: %v, want the variable named as invalid", name, wrong, err)
			}
			t.Setenv(name, "")
		}
	}
}

func TestLoadMigrateUsesItsOwnLogin(t *testing.T) {
	setAPIEnv(t, map[string]string{"NACHO_MIGRATE_DB_USER": "nacho_migrate", "NACHO_MIGRATE_DB_PASSWORD": "migrate-password"})
	cfg, err := LoadMigrate()
	if err != nil {
		t.Fatalf("LoadMigrate: %v", err)
	}
	if cfg.Database.User != "nacho_migrate" || cfg.Database.Password != "migrate-password" {
		t.Errorf("migrate runs as %q, want its own login", cfg.Database.User)
	}
}

// Every role has a pool and limits without being told, worker the largest pool and the most time, and a migration no
// limit for a statement. A value in the environment replaces that of the role that reads it.
func TestDatabaseLimits(t *testing.T) {
	migrateLogin := map[string]string{"NACHO_MIGRATE_DB_USER": "nacho_migrate", "NACHO_MIGRATE_DB_PASSWORD": "migrate-password"}
	load := map[string]func() (Database, error){
		"api":      func() (Database, error) { cfg, err := LoadAPI(); return cfg.Database, err },
		"realtime": func() (Database, error) { cfg, err := LoadRealtime(); return cfg.Database, err },
		"worker":   func() (Database, error) { cfg, err := LoadWorker(); return cfg.Database, err },
		"migrate":  func() (Database, error) { cfg, err := LoadMigrate(); return cfg.Database, err },
	}
	set := DatabaseTimeouts{Connect: 2 * time.Second, Statement: 3 * time.Second, Lock: 4 * time.Second, IdleInTransaction: 6 * time.Second}
	for role, want := range map[string]struct {
		size         int32
		timeouts     DatabaseTimeouts
		sizeAfter    int32
		timeoutAfter DatabaseTimeouts
	}{
		"api":      {10, DatabaseTimeouts{5 * time.Second, 15 * time.Second, 5 * time.Second, 30 * time.Second}, 42, set},
		"realtime": {5, DatabaseTimeouts{5 * time.Second, 15 * time.Second, 5 * time.Second, 30 * time.Second}, 42, set},
		"worker":   {35, DatabaseTimeouts{5 * time.Second, time.Minute, 30 * time.Second, time.Minute}, 42, set},
		"migrate":  {2, DatabaseTimeouts{Connect: 5 * time.Second, Lock: 3 * time.Second}, 2, DatabaseTimeouts{Connect: 5 * time.Second, Lock: 7 * time.Second}},
	} {
		setAPIEnv(t, migrateLogin)
		if got, err := load[role](); err != nil || got.PoolSize != want.size || got.Timeouts != want.timeouts {
			t.Errorf("%s by default: pool %d, %+v, %v; want %d, %+v", role, got.PoolSize, got.Timeouts, err, want.size, want.timeouts)
		}
		changed := maps.Clone(migrateLogin)
		maps.Copy(changed, map[string]string{
			"NACHO_DB_POOL_SIZE": "42", "NACHO_DB_CONNECT_TIMEOUT": "2", "NACHO_DB_STATEMENT_TIMEOUT": "3",
			"NACHO_DB_LOCK_TIMEOUT": "4", "NACHO_DB_IDLE_IN_TRANSACTION_TIMEOUT": "6", "NACHO_MIGRATE_DB_LOCK_TIMEOUT": "7",
		})
		setAPIEnv(t, changed)
		if got, err := load[role](); err != nil || got.PoolSize != want.sizeAfter || got.Timeouts != want.timeoutAfter {
			t.Errorf("%s as set: pool %d, %+v, %v; want %d, %+v", role, got.PoolSize, got.Timeouts, err, want.sizeAfter, want.timeoutAfter)
		}
	}
	// None can be switched off, and a unit is a mistake.
	for _, name := range []string{
		"NACHO_DB_POOL_SIZE", "NACHO_DB_CONNECT_TIMEOUT", "NACHO_DB_STATEMENT_TIMEOUT", "NACHO_DB_LOCK_TIMEOUT",
		"NACHO_DB_IDLE_IN_TRANSACTION_TIMEOUT",
	} {
		for _, value := range []string{"0", "-1", "15s", "1.5", "3601", "99999999999"} {
			if name == "NACHO_DB_POOL_SIZE" && value == "3601" {
				value = "1001"
			}
			setAPIEnv(t, map[string]string{name: value})
			if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), name) {
				t.Errorf("%s=%q: err = %v, want it rejected", name, value, err)
			}
		}
	}
}

func TestDatabaseStringOmitsPassword(t *testing.T) {
	db := Database{Host: "db", Port: 5432, Name: "nacho", User: "nacho_app", Password: "database-password"}
	if got := db.String(); strings.Contains(got, "database-password") || got != "nacho_app@db:5432/nacho" {
		t.Errorf("String = %q", got)
	}
}

func TestNATSStringOmitsCredentials(t *testing.T) {
	cfg := NATS{URL: "nats://nats:4222", User: "nacho", Password: "nats-password", Credentials: natsCredentials}
	if got := fmt.Sprintf("%v %+v", cfg, cfg); got != "nats://nats:4222 nats://nats:4222" {
		t.Errorf("printed as %q", got)
	}
}

// Link previews are on unless the installation switches them off; the calls to the outside have no lists,
// no further ranges and no proxy unless it names them.
func TestLinkPreviewsAndOutboundCalls(t *testing.T) {
	setAPIEnv(t, nil)
	api, err := LoadAPI()
	if err != nil || !api.LinkPreviews {
		t.Fatalf("api by default: %v, %v", api.LinkPreviews, err)
	}
	worker, err := LoadWorker()
	if err != nil || !worker.LinkPreviews {
		t.Fatalf("worker by default: %v, %v", worker.LinkPreviews, err)
	}
	if o := worker.Outbound; o.AllowHosts != nil || o.DenyHosts != nil || o.InternalHosts != nil || o.BlockedRanges != nil || o.Proxy != nil {
		t.Fatalf("outbound by default: %+v", o)
	}

	setAPIEnv(t, map[string]string{
		"NACHO_LINK_PREVIEWS":           "false",
		"NACHO_OUTBOUND_ALLOW_HOSTS":    "example.com, wiki.example.org",
		"NACHO_OUTBOUND_DENY_HOSTS":     "intern.example.com",
		"NACHO_OUTBOUND_INTERNAL_HOSTS": "pages.nacho.svc.cluster.local",
		"NACHO_OUTBOUND_BLOCKED_RANGES": "34.118.224.0/20, 2600:1900::1/44",
		"NACHO_OUTBOUND_PROXY":          "http://proxy.internal:3128",
	})
	if api, err := LoadAPI(); err != nil || api.LinkPreviews {
		t.Fatalf("api switched off: %v, %v", api.LinkPreviews, err)
	}
	worker, err = LoadWorker()
	if err != nil || worker.LinkPreviews {
		t.Fatalf("worker switched off: %v, %v", worker.LinkPreviews, err)
	}
	o := worker.Outbound
	if !slices.Equal(o.AllowHosts, []string{"example.com", "wiki.example.org"}) || !slices.Equal(o.DenyHosts, []string{"intern.example.com"}) ||
		!slices.Equal(o.InternalHosts, []string{"pages.nacho.svc.cluster.local"}) {
		t.Errorf("hosts: %+v", o)
	}
	if len(o.BlockedRanges) != 2 || o.BlockedRanges[0].String() != "34.118.224.0/20" || o.BlockedRanges[1].String() != "2600:1900::/44" {
		t.Errorf("ranges: %v", o.BlockedRanges)
	}
	if o.Proxy == nil || o.Proxy.String() != "http://proxy.internal:3128" {
		t.Errorf("proxy: %v", o.Proxy)
	}

	for name, value := range map[string]string{
		"NACHO_LINK_PREVIEWS":           "off",
		"NACHO_OUTBOUND_ALLOW_HOSTS":    "https://example.com",
		"NACHO_OUTBOUND_DENY_HOSTS":     "Example.com",
		"NACHO_OUTBOUND_BLOCKED_RANGES": "10.0.0.1",
		"NACHO_OUTBOUND_PROXY":          "socks5://proxy:1080",
	} {
		setAPIEnv(t, map[string]string{name: value})
		if _, err := LoadWorker(); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s=%q: err = %v", name, value, err)
		}
	}
}

// An installation takes the errors of its web clients unless it switches them off.
func TestClientErrorReports(t *testing.T) {
	setAPIEnv(t, nil)
	if api, err := LoadAPI(); err != nil || !api.ClientErrorReports {
		t.Errorf("by default: %v, %v", api.ClientErrorReports, err)
	}
	setAPIEnv(t, map[string]string{"NACHO_CLIENT_ERROR_REPORTS": "false"})
	if api, err := LoadAPI(); err != nil || api.ClientErrorReports {
		t.Errorf("switched off: %v, %v", api.ClientErrorReports, err)
	}
	setAPIEnv(t, map[string]string{"NACHO_CLIENT_ERROR_REPORTS": "off"})
	if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), "NACHO_CLIENT_ERROR_REPORTS") {
		t.Errorf("a value that is no switch: %v", err)
	}
}

// Custom commands call out unless the installation switches outbound integrations off; api reads the same lists for
// its calls as worker does for link previews.
func TestOutboundIntegrations(t *testing.T) {
	setAPIEnv(t, nil)
	api, err := LoadAPI()
	if err != nil || !api.OutboundIntegrations {
		t.Fatalf("by default: %v, %v", api.OutboundIntegrations, err)
	}
	if o := api.Outbound; o.AllowHosts != nil || o.DenyHosts != nil || o.InternalHosts != nil || o.BlockedRanges != nil || o.Proxy != nil {
		t.Fatalf("outbound by default: %+v", o)
	}

	setAPIEnv(t, map[string]string{
		"NACHO_OUTBOUND_INTEGRATIONS": "false",
		"NACHO_OUTBOUND_ALLOW_HOSTS":  "hooks.example.com",
	})
	api, err = LoadAPI()
	if err != nil || api.OutboundIntegrations {
		t.Fatalf("switched off: %v, %v", api.OutboundIntegrations, err)
	}
	if !slices.Equal(api.Outbound.AllowHosts, []string{"hooks.example.com"}) {
		t.Errorf("hosts: %+v", api.Outbound)
	}

	for name, value := range map[string]string{
		"NACHO_OUTBOUND_INTEGRATIONS": "no",
		"NACHO_OUTBOUND_ALLOW_HOSTS":  "https://hooks.example.com",
	} {
		setAPIEnv(t, map[string]string{name: value})
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s=%q: err = %v", name, value, err)
		}
	}
}

// The captcha of the registration (docs/specification.md 5.3) is there only with a key; its other settings need one.
func TestTheCaptchaNeedsAKey(t *testing.T) {
	builtIn := map[string]string{}
	setAPIEnv(t, builtIn)
	cfg, err := LoadAPI()
	if err != nil || cfg.Captcha.Key != nil {
		t.Fatalf("API without a key: %+v, %v", cfg.Captcha, err)
	}

	withCaptcha := maps.Clone(builtIn)
	withCaptcha["NACHO_CAPTCHA_KEY"] = "a key of at least sixteen characters"
	setAPIEnv(t, withCaptcha)
	if cfg, err := LoadAPI(); err != nil || string(cfg.Captcha.Key) != "a key of at least sixteen characters" || cfg.Captcha.Complexity != 3000 || cfg.Captcha.Lifetime != 15*time.Minute {
		t.Errorf("captcha: %+v, %v", cfg.Captcha, err)
	}
	for name, value := range map[string]string{
		"NACHO_CAPTCHA_COMPLEXITY":     "2",
		"NACHO_CAPTCHA_EXPIRE_SECONDS": "10",
		"NACHO_CAPTCHA_KEY":            "short",
	} {
		env := maps.Clone(withCaptcha)
		env[name] = value
		setAPIEnv(t, env)
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), name) {
			t.Errorf("%s=%q: %v", name, value, err)
		}
	}
}

func TestCalls(t *testing.T) {
	setAPIEnv(t, nil)
	api, err := LoadAPI()
	if err != nil || api.Calls.Enabled() {
		t.Fatalf("by default: %+v, %v", api.Calls, err)
	}

	secret := strings.Repeat("s", 32)
	on := map[string]string{
		"NACHO_CALLS_PUBLIC_URL": "https://calls.nacho.example",
		"NACHO_CALLS_API_URL":    "http://nacho-calls:7880",
		"NACHO_CALLS_API_KEY":    "nacho",
		"NACHO_CALLS_API_SECRET": secret,
	}
	setAPIEnv(t, on)
	api, err = LoadAPI()
	if err != nil || !api.Calls.Enabled() {
		t.Fatalf("switched on: %+v, %v", api.Calls, err)
	}
	if c := api.Calls; c.PublicURL.String() != "https://calls.nacho.example" || c.APIURL.String() != "http://nacho-calls:7880" ||
		c.APIKey != "nacho" || c.APISecret != secret || c.MaxParticipants != 50 {
		t.Errorf("calls = %+v", c)
	}
	worker, err := LoadWorker()
	if err != nil || worker.Calls.APIKey != "nacho" || worker.Calls.MaxParticipants != 50 {
		t.Fatalf("worker: %+v, %v", worker.Calls, err)
	}

	for name, value := range map[string]string{
		"NACHO_CALLS_PUBLIC_URL":       "http://calls.nacho.example",
		"NACHO_CALLS_API_URL":          "",
		"NACHO_CALLS_API_KEY":          "two words",
		"NACHO_CALLS_API_SECRET":       "short",
		"NACHO_CALLS_MAX_PARTICIPANTS": "1",
	} {
		env := map[string]string{name: value}
		for key, value := range on {
			if key != name {
				env[key] = value
			}
		}
		setAPIEnv(t, env)
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), name) || strings.Contains(err.Error(), secret) {
			t.Errorf("%s=%q: err = %v", name, value, err)
		}
	}
}

func TestSearchEngine(t *testing.T) {
	setAPIEnv(t, map[string]string{"NACHO_OPENSEARCH_USER": "nacho"})
	api, err := LoadAPI()
	if err != nil || api.Search != (Search{}) {
		t.Fatalf("by default: %+v, %v", api.Search, err)
	}

	const secret = "a password of the engine"
	on := map[string]string{
		"NACHO_OPENSEARCH_URL": "http://nacho-opensearch:9200", "NACHO_OPENSEARCH_USER": "nacho", "NACHO_OPENSEARCH_PASSWORD": secret,
	}
	setAPIEnv(t, on)
	api, err = LoadAPI()
	if s := api.Search; err != nil || s.URL.String() != "http://nacho-opensearch:9200" || s.User != "nacho" || s.Password != secret || s.IndexPrefix != "nacho" {
		t.Fatalf("switched on: %+v, %v", api.Search, err)
	}
	worker, err := LoadWorker()
	if err != nil || worker.Search.User != "nacho" || worker.Search.IndexPrefix != "nacho" {
		t.Fatalf("worker: %+v, %v", worker.Search, err)
	}

	for _, tc := range []struct{ name, value string }{
		{"NACHO_OPENSEARCH_URL", "nacho-opensearch:9200"},
		{"NACHO_OPENSEARCH_URL", "https://nacho:" + secret + "@search.example.com"},
		{"NACHO_OPENSEARCH_USER", ""},
		{"NACHO_OPENSEARCH_USER", "na:cho"},
		{"NACHO_OPENSEARCH_PASSWORD", ""},
		{"NACHO_OPENSEARCH_INDEX_PREFIX", "Nacho"},
		{"NACHO_OPENSEARCH_INDEX_PREFIX", "-nacho"},
		{"NACHO_OPENSEARCH_INDEX_PREFIX", "nacho*"},
		{"NACHO_OPENSEARCH_INDEX_PREFIX", strings.Repeat("n", 64)},
	} {
		env := maps.Clone(on)
		env[tc.name] = tc.value
		setAPIEnv(t, env)
		if _, err := LoadAPI(); err == nil || !strings.Contains(err.Error(), tc.name) || strings.Contains(err.Error(), secret) {
			t.Errorf("%s=%q: err = %v", tc.name, tc.value, err)
		}
	}
}
