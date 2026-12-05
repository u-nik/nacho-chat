// Package config is the one place where a role reads its configuration. Every role validates all of its
// values at start and reports everything that is missing at once, by name only.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net/mail"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// Database describes one PostgreSQL login. The parts stay separate so that a password never has to be
// escaped into a URL.
type Database struct {
	Host     string
	Port     uint16
	Name     string
	User     string
	Password string
	SSLMode  string
}

type Common struct {
	LogLevel     slog.Level
	InternalAddr string
	Database     Database
}

// IdentityProvider is the OIDC client of the application at Keycloak.
type IdentityProvider struct {
	IssuerURL    string
	ClientID     string
	ClientSecret string
}

type API struct {
	Common
	HTTPAddr   string
	PublicURL  *url.URL
	NATSURL    string
	OIDC       IdentityProvider
	SecretKeys [][]byte
	WebDir     string
}

type Realtime struct {
	Common
	HTTPAddr  string
	PublicURL *url.URL
	NATSURL   string
	// NATSReplicas is on how many nodes of NATS the store for presence lies: all of a cluster, 1 without one.
	NATSReplicas int
}

// Mail is the server the application hands its e-mails to, and who they come from.
type Mail struct {
	Host string
	Port uint16
	// Security is starttls, tls or none.
	Security string
	// User and Password are both empty for a server that takes mail without sign-in.
	User     string
	Password string
	From     string
	FromName string
}

// Worker ends sessions at Keycloak, so it needs the client and the keys that open stored refresh tokens.
// It also sends the e-mails of the application; their links start at the public address.
type Worker struct {
	Common
	PublicURL  *url.URL
	OIDC       IdentityProvider
	SecretKeys [][]byte
	Mail       Mail
}

type Migrate struct {
	LogLevel slog.Level
	Database Database
}

type reader struct {
	lookup  func(string) (string, bool)
	missing []string
	invalid []string
}

func newReader() *reader { return &reader{lookup: os.LookupEnv} }

func (r *reader) optional(name, fallback string) string {
	if v, ok := r.lookup(name); ok && v != "" {
		return v
	}
	return fallback
}

func (r *reader) required(name string) string {
	v, ok := r.lookup(name)
	if !ok || v == "" {
		r.missing = append(r.missing, name)
		return ""
	}
	return v
}

func (r *reader) fail(name, reason string) {
	r.invalid = append(r.invalid, name+": "+reason)
}

func (r *reader) err() error {
	var problems []string
	if len(r.missing) > 0 {
		problems = append(problems, "missing: "+strings.Join(r.missing, ", "))
	}
	if len(r.invalid) > 0 {
		problems = append(problems, "invalid: "+strings.Join(r.invalid, "; "))
	}
	if len(problems) == 0 {
		return nil
	}
	return errors.New("configuration: " + strings.Join(problems, " | "))
}

func (r *reader) logLevel() slog.Level {
	var level slog.Level
	if err := level.UnmarshalText([]byte(r.optional("NACHO_LOG_LEVEL", "info"))); err != nil {
		r.fail("NACHO_LOG_LEVEL", "expected debug, info, warn or error")
	}
	return level
}

func (r *reader) database(userVar, passwordVar string) Database {
	db := Database{
		Host:     r.required("NACHO_DB_HOST"),
		Name:     r.required("NACHO_DB_NAME"),
		User:     r.required(userVar),
		Password: r.required(passwordVar),
		SSLMode:  r.optional("NACHO_DB_SSLMODE", "require"),
	}
	port, err := strconv.ParseUint(r.optional("NACHO_DB_PORT", "5432"), 10, 16)
	if err != nil {
		r.fail("NACHO_DB_PORT", "expected a port number")
	}
	db.Port = uint16(port)
	switch db.SSLMode {
	case "disable", "require", "verify-ca", "verify-full":
	default:
		r.fail("NACHO_DB_SSLMODE", "expected disable, require, verify-ca or verify-full")
	}
	return db
}

func (r *reader) common() Common {
	return Common{
		LogLevel:     r.logLevel(),
		InternalAddr: r.optional("NACHO_INTERNAL_ADDR", ":9090"),
		Database:     r.database("NACHO_DB_USER", "NACHO_DB_PASSWORD"),
	}
}

// publicURL is the address under which browsers reach the application: scheme and host, nothing else.
func (r *reader) publicURL() *url.URL {
	const name = "NACHO_PUBLIC_URL"
	raw := r.required(name)
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		r.fail(name, "expected scheme and host only, e.g. https://app.example.com")
		return nil
	}
	if u.Scheme != "https" {
		r.fail(name, "must be https: the session cookie is Secure and bound to this host")
		return nil
	}
	// Requests are checked against this value character by character (urls.OriginAllowed).
	if u.Host != strings.ToLower(u.Host) || u.Port() == "443" || strings.HasSuffix(u.Host, ":") {
		r.fail(name, "expected the origin as browsers send it: lower-case host, no default port")
		return nil
	}
	u.Path = ""
	return u
}

func (r *reader) identityProvider() IdentityProvider {
	return IdentityProvider{
		IssuerURL:    r.required("NACHO_OIDC_ISSUER_URL"),
		ClientID:     r.required("NACHO_OIDC_CLIENT_ID"),
		ClientSecret: r.required("NACHO_OIDC_CLIENT_SECRET"),
	}
}

// secretKeys reads the keys that encrypt refresh tokens and the login cookie. The first key encrypts, all
// of them decrypt; secret.Box describes how a key is replaced.
func (r *reader) secretKeys() [][]byte {
	const name = "NACHO_SECRET_KEYS"
	raw := r.required(name)
	if raw == "" {
		return nil
	}
	var keys [][]byte
	for _, part := range strings.Split(raw, ",") {
		key, err := base64.StdEncoding.DecodeString(strings.TrimSpace(part))
		if err != nil || len(key) != 32 {
			r.fail(name, "expected comma-separated base64 keys of 32 bytes each")
			return nil
		}
		keys = append(keys, key)
	}
	return keys
}

func (r *reader) mail() Mail {
	cfg := Mail{
		Host:     r.required("NACHO_SMTP_HOST"),
		Security: r.optional("NACHO_SMTP_SECURITY", "starttls"),
		User:     r.optional("NACHO_SMTP_USER", ""),
		Password: r.optional("NACHO_SMTP_PASSWORD", ""),
		From:     r.required("NACHO_MAIL_FROM"),
		FromName: r.optional("NACHO_MAIL_FROM_NAME", "Nacho"),
	}
	port, err := strconv.ParseUint(r.optional("NACHO_SMTP_PORT", "587"), 10, 16)
	if err != nil || port == 0 {
		r.fail("NACHO_SMTP_PORT", "expected a port number")
	}
	cfg.Port = uint16(port)
	switch cfg.Security {
	case "starttls", "tls", "none":
	default:
		r.fail("NACHO_SMTP_SECURITY", "expected starttls, tls or none")
	}
	if (cfg.User == "") != (cfg.Password == "") {
		r.fail("NACHO_SMTP_USER", "set together with NACHO_SMTP_PASSWORD or not at all")
	}
	if cfg.User != "" && cfg.Security == "none" {
		r.fail("NACHO_SMTP_SECURITY", "a password is never sent over a connection without TLS")
	}
	if cfg.From != "" {
		if parsed, err := mail.ParseAddress(cfg.From); err != nil || parsed.Address != cfg.From {
			r.fail("NACHO_MAIL_FROM", "expected a bare e-mail address")
		}
	}
	if strings.ContainsAny(cfg.FromName, "\r\n") {
		r.fail("NACHO_MAIL_FROM_NAME", "expected a single line")
	}
	return cfg
}

func LoadAPI() (API, error) {
	r := newReader()
	cfg := API{
		Common:     r.common(),
		HTTPAddr:   r.optional("NACHO_HTTP_ADDR", ":8080"),
		PublicURL:  r.publicURL(),
		NATSURL:    r.required("NACHO_NATS_URL"),
		OIDC:       r.identityProvider(),
		SecretKeys: r.secretKeys(),
		WebDir:     r.required("NACHO_WEB_DIR"),
	}
	return cfg, r.err()
}

func LoadRealtime() (Realtime, error) {
	r := newReader()
	cfg := Realtime{
		Common:    r.common(),
		HTTPAddr:  r.optional("NACHO_HTTP_ADDR", ":8080"),
		PublicURL: r.publicURL(),
		NATSURL:   r.required("NACHO_NATS_URL"),
	}
	// NATS replicates a stream over one, three or five nodes.
	switch replicas := r.optional("NACHO_NATS_REPLICAS", "1"); replicas {
	case "1", "3", "5":
		cfg.NATSReplicas = int(replicas[0] - '0')
	default:
		r.fail("NACHO_NATS_REPLICAS", "expected 1, 3 or 5")
	}
	return cfg, r.err()
}

func LoadWorker() (Worker, error) {
	r := newReader()
	cfg := Worker{
		Common:     r.common(),
		PublicURL:  r.publicURL(),
		OIDC:       r.identityProvider(),
		SecretKeys: r.secretKeys(),
		Mail:       r.mail(),
	}
	return cfg, r.err()
}

func LoadMigrate() (Migrate, error) {
	r := newReader()
	cfg := Migrate{
		LogLevel: r.logLevel(),
		Database: r.database("NACHO_MIGRATE_DB_USER", "NACHO_MIGRATE_DB_PASSWORD"),
	}
	return cfg, r.err()
}

// String keeps credentials out of anything that prints a Database by accident.
func (d Database) String() string {
	return fmt.Sprintf("%s@%s:%d/%s", d.User, d.Host, d.Port, d.Name)
}
