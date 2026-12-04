package config

import (
	"encoding/base64"
	"strings"
	"testing"
)

var validKey = base64.StdEncoding.EncodeToString(make([]byte, 32))

func setAPIEnv(t *testing.T, overrides map[string]string) {
	t.Helper()
	env := map[string]string{
		"NACHO_DB_HOST":            "db",
		"NACHO_DB_NAME":            "nacho",
		"NACHO_DB_USER":            "nacho_app",
		"NACHO_DB_PASSWORD":        "database-password",
		"NACHO_PUBLIC_URL":         "https://app.nacho.example",
		"NACHO_NATS_URL":           "nats://nats:4222",
		"NACHO_OIDC_ISSUER_URL":    "https://auth.nacho.example/realms/nacho",
		"NACHO_OIDC_CLIENT_ID":     "nacho-web",
		"NACHO_OIDC_CLIENT_SECRET": "client-secret-value",
		"NACHO_SECRET_KEYS":        validKey,
		"NACHO_WEB_DIR":            "/app/web",
		// Defaults apply when these are unset; an empty value counts as unset.
		"NACHO_DB_PORT": "", "NACHO_DB_SSLMODE": "", "NACHO_LOG_LEVEL": "", "NACHO_HTTP_ADDR": "", "NACHO_INTERNAL_ADDR": "",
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
		"NACHO_DB_PASSWORD":        "",
		"NACHO_OIDC_CLIENT_SECRET": "",
		"NACHO_PUBLIC_URL":         "http://app.nacho.example",
		"NACHO_SECRET_KEYS":        "c2VjcmV0LWJ1dC10b28tc2hvcnQ=",
		"NACHO_DB_PORT":            "70000",
		"NACHO_DB_SSLMODE":         "prefer",
		"NACHO_LOG_LEVEL":          "loud",
	})
	_, err := LoadAPI()
	if err == nil {
		t.Fatal("LoadAPI accepted an invalid configuration")
	}
	message := err.Error()
	for _, name := range []string{
		"NACHO_DB_PASSWORD", "NACHO_OIDC_CLIENT_SECRET", "NACHO_PUBLIC_URL", "NACHO_SECRET_KEYS", "NACHO_DB_PORT",
		"NACHO_DB_SSLMODE", "NACHO_LOG_LEVEL",
	} {
		if !strings.Contains(message, name) {
			t.Errorf("message does not name %s: %s", name, message)
		}
	}
	for _, value := range []string{"c2VjcmV0LWJ1dC10b28tc2hvcnQ=", "client-secret-value", "database-password"} {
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

// worker ends sessions at Keycloak: it needs the client and the keys, but no public address.
func TestLoadWorker(t *testing.T) {
	setAPIEnv(t, map[string]string{"NACHO_PUBLIC_URL": "", "NACHO_NATS_URL": "", "NACHO_WEB_DIR": ""})
	cfg, err := LoadWorker()
	if err != nil {
		t.Fatalf("LoadWorker: %v", err)
	}
	if cfg.OIDC.ClientID != "nacho-web" || cfg.OIDC.IssuerURL == "" || cfg.OIDC.ClientSecret == "" || len(cfg.SecretKeys) != 1 {
		t.Errorf("worker configuration lacks the identity provider or the keys")
	}

	setAPIEnv(t, map[string]string{"NACHO_OIDC_CLIENT_SECRET": "", "NACHO_SECRET_KEYS": ""})
	_, err = LoadWorker()
	if err == nil || !strings.Contains(err.Error(), "NACHO_OIDC_CLIENT_SECRET") || !strings.Contains(err.Error(), "NACHO_SECRET_KEYS") {
		t.Errorf("err = %v, want both missing values named", err)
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

func TestDatabaseStringOmitsPassword(t *testing.T) {
	db := Database{Host: "db", Port: 5432, Name: "nacho", User: "nacho_app", Password: "database-password"}
	if got := db.String(); strings.Contains(got, "database-password") || got != "nacho_app@db:5432/nacho" {
		t.Errorf("String = %q", got)
	}
}
