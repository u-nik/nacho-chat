// Package config is the one place where a role reads its configuration. Every role validates all of its
// values at start and reports everything that is missing at once, by name only.
package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/mail"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/u-nik/nacho-chat/apps/server/internal/installation"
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
	// PoolSize is how many connections the pool of a role opens at most; 0 leaves it to pgx, which goes by the CPUs
	// of the node. What a role opens next to its pool is not in it (docs/specification.md 7.1).
	PoolSize int32
	Timeouts DatabaseTimeouts
}

// DatabaseTimeouts bound what a connection may take, 0 for no limit (docs/specification.md 5.5). A job that takes
// longer for a good reason sets a limit of its own in its transaction (db.AllowLonger).
type DatabaseTimeouts struct {
	// Connect is for opening a connection, up to the end of its sign-in.
	Connect time.Duration
	// Statement is for one statement, the wait for its locks included.
	Statement time.Duration
	// Lock is for the wait for one lock.
	Lock time.Duration
	// IdleInTransaction is for how long a transaction may do nothing; PostgreSQL then ends the connection.
	IdleInTransaction time.Duration
}

// The defaults of the roles; the chart sets every value itself (.infra/values.yaml). worker has more connections, for
// its queues together (worker.PoolSize), and more time: nobody waits for a job, and an attempt that breaks off costs
// one of its few.
var (
	apiDatabase = databaseDefaults{poolSize: 10, timeouts: DatabaseTimeouts{
		Connect: 5 * time.Second, Statement: 15 * time.Second, Lock: 5 * time.Second, IdleInTransaction: 30 * time.Second,
	}}
	realtimeDatabase = databaseDefaults{poolSize: 5, timeouts: apiDatabase.timeouts}
	workerDatabase   = databaseDefaults{poolSize: 35, timeouts: DatabaseTimeouts{
		Connect: 5 * time.Second, Statement: time.Minute, Lock: 30 * time.Second, IdleInTransaction: time.Minute,
	}}
	// migrate takes as long as a migration needs, but does not wait long for a lock: whoever wants the table after it
	// waits behind it, and api gives up after five seconds. It runs on one connection after the other.
	migrateDatabase = databaseDefaults{poolSize: 2, timeouts: DatabaseTimeouts{
		Connect: 5 * time.Second, Lock: 3 * time.Second,
	}}
)

type databaseDefaults struct {
	poolSize int32
	timeouts DatabaseTimeouts
}

type Common struct {
	LogLevel     slog.Level
	InternalAddr string
	Database     Database
	Traces       Traces
	// MemoryLimit is the memory limit of the container in bytes, 0 for none. The runtime keeps its memory
	// below nine tenths of it (cmd/nacho), unless GOMEMLIMIT says otherwise.
	MemoryLimit int64
}

// Traces is where a role sends its traces (docs/specification.md 4.4). Without an endpoint it records none.
type Traces struct {
	// Endpoint is the OTLP/HTTP address of the collector, scheme and host only, e.g.
	// http://tempo.monitoring:4318; the traces go to its path /v1/traces.
	Endpoint *url.URL
	// SampleRatio is the share of requests and jobs that start a trace, from 0 to 1.
	SampleRatio float64
}

// ObjectStore is the S3 service the files lie in. Endpoint is how the roles reach it, PublicURL how
// browsers do; both address the bucket by path.
type ObjectStore struct {
	Endpoint  *url.URL
	PublicURL *url.URL
	Region    string
	Bucket    string
	AccessKey string
	SecretKey string
	// ManageBucket lets api create the bucket and set who may upload into it from a browser. It is for the
	// object store of the chart; a bucket somebody else manages is set up there.
	ManageBucket bool
	// UploadOrigins are further origins whose pages may upload into a managed bucket, besides the one of
	// the application: the development server of the web client, which runs under a port of its own.
	UploadOrigins []string
}

// NATS is how a role reaches NATS and signs in to it: as User with Password, with Credentials, or as nobody where all
// three are empty. They stay out of the address, which ends up in errors (docs/specification.md 5.8).
type NATS struct {
	// URL is one address or several, separated by commas: nats://host:port, or tls://host:port to connect only over
	// TLS.
	URL      string
	User     string
	Password string
	// Credentials is the content of a credentials file of NATS (.creds): the signed token of a user and its key.
	Credentials string
}

// Push is Web Push: the key the server shows push services, and which of them it calls.
type Push struct {
	// PrivateKey is the VAPID key, the 32 bytes of a private key on P-256; empty where the environment
	// offers no Web Push.
	PrivateKey []byte
	// Hosts are push services taken in addition to the ones the server knows.
	Hosts []string
}

type API struct {
	Common
	HTTPAddr  string
	PublicURL *url.URL
	NATS      NATS
	// Captcha guards the registration; empty without a key.
	Captcha Captcha
	// SignIn is how the built-in sign-in lets people in: the password and the providers.
	SignIn      SignIn
	SecretKeys  [][]byte
	WebDir      string
	ObjectStore ObjectStore
	// Push tells api which key browsers sign up with and which addresses it takes from them.
	Push Push
	// RateLimitFactor multiplies the rate limits of frequent actions (ratelimit.Rules.Scaled); 1 in
	// production. Locally the browser tests fill long histories in seconds.
	RateLimitFactor int
	// TrustedProxies is how many proxies stand between browsers and api, the Ingress controller included, each of which
	// adds the address it was called from to X-Forwarded-For; 0 where the installation does not say
	// (docs/specification.md 5.7, httpx.ClientAddress).
	TrustedProxies int
	// Installation is who may register and who may create Spaces.
	Installation installation.Settings
	// AppName is the name under which browsers install the app of this installation; empty for the product
	// name the web client was built with (docs/specification.md 3.16).
	AppName string
	// LinkPreviews is the switch of the installation for link previews: api notes the links of a message
	// only with it.
	LinkPreviews bool
	// OutboundIntegrations is the switch of the installation for what calls the systems of a Space: api runs
	// custom commands only with it and queues no call of an event subscription without it (docs/specification.md
	// 3.10, 3.26). Outbound is how api calls them.
	OutboundIntegrations bool
	Outbound             Outbound
	// ClientErrorReports is the switch of the installation for the reports of errors in the web client
	// (docs/specification.md 4.4): without it, api takes none and tells the clients to send none.
	ClientErrorReports bool
	// Calls is the media server of calls: api hands out the tokens for it and takes what it reports
	// (docs/specification.md 3.29).
	Calls Calls
	// Search is the search engine: api asks it.
	Search Search
	// MCP is whether people may connect applications, and which ones the installation names (docs/specification.md 3.30).
	MCP MCP
}

type Realtime struct {
	Common
	HTTPAddr  string
	PublicURL *url.URL
	NATS      NATS
	// NATSReplicas is on how many nodes of NATS the store for presence lies: all of a cluster, 1 without one.
	NATSReplicas int
	// MaxConnections is how many WebSocket connections the pod holds at most, 0 for no limit.
	MaxConnections int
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

// Worker ends sessions at the identity providers that follow them, so it needs the keys that open stored refresh
// tokens. It also sends the e-mails of the application; their links start at the public address. It reads
// uploaded files from the object store and tells browsers over NATS what became of them. It sends Web
// Push, signed with the same key api hands to browsers. It checks every uploaded file with clamd.
type Worker struct {
	Common
	PublicURL *url.URL
	NATS      NATS
	// SignIn names the providers of the built-in sign-in, whose sessions worker ends at them.
	SignIn      SignIn
	SecretKeys  [][]byte
	Mail        Mail
	ObjectStore ObjectStore
	Push        Push
	// ClamdAddress is host:port of clamd. Empty: there is no scanner, and worker releases every file as not
	// checked.
	ClamdAddress string
	// Installation is who may register, which the e-mail of an invitation tells, and who may create Spaces.
	Installation installation.Settings
	// LinkPreviews is the switch of the installation for link previews; Outbound is how worker calls the
	// pages (docs/specification.md 3.20).
	LinkPreviews bool
	// OutboundIntegrations is the switch of the installation for what calls the systems of a Space: worker makes
	// the calls of event subscriptions only with it (docs/specification.md 3.26), through Outbound as well.
	OutboundIntegrations bool
	Outbound             Outbound
	// Calls is the media server of calls: worker asks it who is in a call and removes who may no longer be there.
	Calls Calls
	// Search is the search engine: worker writes its index.
	Search Search
}

// Search is the search engine beside PostgreSQL, OpenSearch (docs/specification.md 5.11). Without URL the installation has
// none, and PostgreSQL alone searches.
type Search struct {
	URL      *url.URL
	User     string
	Password string
	// IndexPrefix is what the names of its indices begin with, so that several installations can share one OpenSearch.
	IndexPrefix string
}

// Calls is the media server of audio and video calls, LiveKit (docs/specification.md 3.29, 5.15). Without
// PublicURL the installation has no calls, and nothing else of it is read.
type Calls struct {
	// PublicURL is where browsers reach the media server, scheme and host only; its signalling runs over
	// WebSocket at the same host.
	PublicURL *url.URL
	// APIURL is how api and worker reach the API of the media server inside the cluster.
	APIURL *url.URL
	// APIKey and APISecret are the key pair api and the media server share: api signs the tokens of browsers
	// with it, and the media server signs what it reports.
	APIKey    string
	APISecret string
	// MaxParticipants is how many people may be in one call at once.
	MaxParticipants int
}

// Enabled reports whether the installation has calls.
func (c Calls) Enabled() bool { return c.PublicURL != nil }

// Outbound is what the installation sets about calls to addresses from users (internal/outbound).
type Outbound struct {
	// AllowHosts, if not empty, are the only hosts called; DenyHosts are never called. Each counts with
	// everything below it.
	AllowHosts []string
	DenyHosts  []string
	// InternalHosts may lead into the refused ranges, exactly these names.
	InternalHosts []string
	// BlockedRanges are refused besides the built-in ranges: the pod and service ranges of the cluster.
	BlockedRanges []netip.Prefix
	// Proxy carries every call, nil for none.
	Proxy *url.URL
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

// Bounds of the pool: with one connection a single slow query would stop the whole role, and PostgreSQL is not made for
// thousands.
const (
	minPoolSize = 2
	maxPoolSize = 1000
	// maxDatabaseTimeout bounds each timeout, in seconds.
	maxDatabaseTimeout = 3600
)

// roleDatabase reads the login of the application with the pool and the timeouts of a role.
func (r *reader) roleDatabase(defaults databaseDefaults) Database {
	const sizeName = "NACHO_DB_POOL_SIZE"
	db := r.database("NACHO_DB_USER", "NACHO_DB_PASSWORD")
	size, err := strconv.ParseInt(r.optional(sizeName, strconv.Itoa(int(defaults.poolSize))), 10, 32)
	if err != nil || size < minPoolSize || size > maxPoolSize {
		r.fail(sizeName, fmt.Sprintf("expected a whole number from %d to %d", minPoolSize, maxPoolSize))
	}
	db.PoolSize = int32(size)
	db.Timeouts = DatabaseTimeouts{
		Connect:           r.databaseTimeout("NACHO_DB_CONNECT_TIMEOUT", defaults.timeouts.Connect),
		Statement:         r.databaseTimeout("NACHO_DB_STATEMENT_TIMEOUT", defaults.timeouts.Statement),
		Lock:              r.databaseTimeout("NACHO_DB_LOCK_TIMEOUT", defaults.timeouts.Lock),
		IdleInTransaction: r.databaseTimeout("NACHO_DB_IDLE_IN_TRANSACTION_TIMEOUT", defaults.timeouts.IdleInTransaction),
	}
	return db
}

// databaseTimeout reads a timeout in whole seconds. None can be switched off: without one, a single statement holds a
// connection for as long as it likes.
func (r *reader) databaseTimeout(name string, fallback time.Duration) time.Duration {
	seconds, err := strconv.Atoi(r.optional(name, strconv.Itoa(int(fallback/time.Second))))
	if err != nil || seconds < 1 || seconds > maxDatabaseTimeout {
		r.fail(name, fmt.Sprintf("expected a whole number of seconds from 1 to %d", maxDatabaseTimeout))
		return fallback
	}
	return time.Duration(seconds) * time.Second
}

func (r *reader) common(database databaseDefaults) Common {
	return Common{
		LogLevel:     r.logLevel(),
		InternalAddr: r.optional("NACHO_INTERNAL_ADDR", ":9090"),
		Database:     r.roleDatabase(database),
		Traces:       r.traces(),
		MemoryLimit:  r.count("NACHO_MEMORY_LIMIT"),
	}
}

func (r *reader) traces() Traces {
	const endpointName, ratioName = "NACHO_TRACES_ENDPOINT", "NACHO_TRACES_SAMPLE_RATIO"
	var cfg Traces
	ratio, err := strconv.ParseFloat(r.optional(ratioName, "0.1"), 64)
	if err != nil || !(ratio >= 0 && ratio <= 1) {
		r.fail(ratioName, "expected a number from 0 to 1")
	} else {
		cfg.SampleRatio = ratio
	}
	if r.optional(endpointName, "") != "" {
		cfg.Endpoint = r.endpoint(endpointName, "http", "https")
	}
	return cfg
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

// Captcha is the captcha of the built-in registration (docs/specification.md 5.3): the key that signs its challenges,
// the highest counter a challenge needs and how long one holds. Without a key there is none.
type Captcha struct {
	Key        []byte
	Complexity int64
	Lifetime   time.Duration
}

// captcha reads the captcha of the registration.
func (r *reader) captcha() Captcha {
	const keyName, complexityName, lifetimeName = "NACHO_CAPTCHA_KEY", "NACHO_CAPTCHA_COMPLEXITY", "NACHO_CAPTCHA_EXPIRE_SECONDS"
	key := r.optional(keyName, "")
	if key == "" {
		for _, name := range []string{complexityName, lifetimeName} {
			if r.optional(name, "") != "" {
				r.fail(name, "set only together with "+keyName)
			}
		}
		return Captcha{}
	}
	if len(key) < 16 {
		r.fail(keyName, "expected at least 16 characters")
	}
	complexity, err := strconv.ParseInt(r.optional(complexityName, "3000"), 10, 64)
	if err != nil || complexity < 3 || complexity > 1_000_000 {
		r.fail(complexityName, "expected a whole number from 3 to 1000000")
	}
	seconds, err := strconv.Atoi(r.optional(lifetimeName, "900"))
	if err != nil || seconds < 60 || seconds > 3600 {
		r.fail(lifetimeName, "expected a whole number of seconds from 60 to 3600")
	}
	return Captcha{Key: []byte(key), Complexity: complexity, Lifetime: time.Duration(seconds) * time.Second}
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

// push reads the key and the list of push services of Web Push. Both are optional: without a key the
// environment offers no Web Push.
func (r *reader) push() Push {
	const keyName, hostsName = "NACHO_PUSH_VAPID_PRIVATE_KEY", "NACHO_PUSH_HOSTS"
	var cfg Push
	if raw := r.optional(keyName, ""); raw != "" {
		key, err := base64.RawURLEncoding.DecodeString(strings.TrimRight(raw, "="))
		if err != nil || len(key) != 32 {
			r.fail(keyName, "expected a key of 32 bytes in base64url")
		} else {
			cfg.PrivateKey = key
		}
	}
	for host := range strings.SplitSeq(r.optional(hostsName, ""), ",") {
		if host == "" {
			continue
		}
		// A host as it stands in an address: no scheme, no port, no path.
		if host != strings.ToLower(host) || strings.ContainsAny(host, " /:@*") || !strings.Contains(host, ".") {
			r.fail(hostsName, "expected host names in lower case, separated by commas")
			continue
		}
		cfg.Hosts = append(cfg.Hosts, host)
	}
	return cfg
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

// endpoint reads the address of a service: scheme and host, nothing else.
func (r *reader) endpoint(name string, schemes ...string) *url.URL {
	raw := r.required(name)
	if raw == "" {
		return nil
	}
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" || u.User != nil {
		r.fail(name, "expected scheme and host only")
		return nil
	}
	if !slices.Contains(schemes, u.Scheme) {
		r.fail(name, "expected the scheme "+strings.Join(schemes, " or "))
		return nil
	}
	// A signature covers the host exactly as the request names it.
	if u.Host != strings.ToLower(u.Host) || strings.HasSuffix(u.Host, ":") ||
		(u.Scheme == "https" && u.Port() == "443") || (u.Scheme == "http" && u.Port() == "80") {
		r.fail(name, "expected the host as clients send it: lower-case, no default port")
		return nil
	}
	u.Path = ""
	return u
}

func (r *reader) objectStore() ObjectStore {
	cfg := ObjectStore{
		Endpoint: r.endpoint("NACHO_S3_ENDPOINT", "http", "https"),
		// Browsers load from here into pages served over HTTPS.
		PublicURL: r.endpoint("NACHO_S3_PUBLIC_URL", "https"),
		Region:    r.optional("NACHO_S3_REGION", "us-east-1"),
		Bucket:    r.required("NACHO_S3_BUCKET"),
		AccessKey: r.required("NACHO_S3_ACCESS_KEY"),
		SecretKey: r.required("NACHO_S3_SECRET_KEY"),
	}
	if strings.ContainsAny(cfg.Bucket, "/?#% ") {
		r.fail("NACHO_S3_BUCKET", "expected the name of a bucket")
	}
	for origin := range strings.SplitSeq(r.optional("NACHO_S3_UPLOAD_ORIGINS", ""), ",") {
		if origin == "" {
			continue
		}
		u, err := url.Parse(origin)
		if err != nil || u.Scheme != "https" || u.Host == "" || u.Scheme+"://"+u.Host != origin || origin != strings.ToLower(origin) {
			r.fail("NACHO_S3_UPLOAD_ORIGINS", "expected origins as browsers send them, separated by commas")
			break
		}
		cfg.UploadOrigins = append(cfg.UploadOrigins, origin)
	}
	switch r.optional("NACHO_S3_MANAGE_BUCKET", "false") {
	case "true":
		cfg.ManageBucket = true
	case "false":
	default:
		r.fail("NACHO_S3_MANAGE_BUCKET", "expected true or false")
	}
	return cfg
}

// switchOn reads a switch that is on unless it says false.
func (r *reader) switchOn(name string) bool {
	switch r.optional(name, "true") {
	case "true":
		return true
	case "false":
		return false
	}
	r.fail(name, "expected true or false")
	return false
}

// hosts reads a list of host names, separated by commas.
func (r *reader) hosts(name string) []string {
	var hosts []string
	for host := range strings.SplitSeq(r.optional(name, ""), ",") {
		if host = strings.TrimSpace(host); host == "" {
			continue
		}
		// A host as it stands in an address: no scheme, no port, no path.
		if host != strings.ToLower(host) || strings.ContainsAny(host, " /:@*?#") {
			r.fail(name, "expected host names in lower case, separated by commas")
			continue
		}
		hosts = append(hosts, host)
	}
	return hosts
}

// outbound reads how api and worker call addresses from users.
func (r *reader) outbound() Outbound {
	const rangesName, proxyName = "NACHO_OUTBOUND_BLOCKED_RANGES", "NACHO_OUTBOUND_PROXY"
	cfg := Outbound{
		AllowHosts:    r.hosts("NACHO_OUTBOUND_ALLOW_HOSTS"),
		DenyHosts:     r.hosts("NACHO_OUTBOUND_DENY_HOSTS"),
		InternalHosts: r.hosts("NACHO_OUTBOUND_INTERNAL_HOSTS"),
	}
	for entry := range strings.SplitSeq(r.optional(rangesName, ""), ",") {
		if entry = strings.TrimSpace(entry); entry == "" {
			continue
		}
		prefix, err := netip.ParsePrefix(entry)
		if err != nil {
			r.fail(rangesName, "expected address ranges such as 10.0.0.0/8, separated by commas")
			continue
		}
		cfg.BlockedRanges = append(cfg.BlockedRanges, prefix.Masked())
	}
	if raw := r.optional(proxyName, ""); raw != "" {
		proxy, err := url.Parse(raw)
		if err != nil || (proxy.Scheme != "http" && proxy.Scheme != "https") || proxy.Host == "" || (proxy.Path != "" && proxy.Path != "/") {
			r.fail(proxyName, "expected the address of an HTTP proxy, http://host:port")
		} else {
			cfg.Proxy = proxy
		}
	}
	return cfg
}

// nats reads how a role reaches NATS and what it signs in with.
func (r *reader) nats() NATS {
	const urlName, userName, passwordName, credentialsName = "NACHO_NATS_URL", "NACHO_NATS_USER", "NACHO_NATS_PASSWORD",
		"NACHO_NATS_CREDENTIALS"
	cfg := NATS{
		URL:         r.required(urlName),
		User:        r.optional(userName, ""),
		Password:    r.optional(passwordName, ""),
		Credentials: r.optional(credentialsName, ""),
	}
	switch {
	case cfg.URL == "":
	case strings.Contains(cfg.URL, "@"):
		r.fail(urlName, "expected an address without credentials, they belong in "+userName+" and "+passwordName)
	case !natsAddresses(cfg.URL):
		r.fail(urlName, "expected nats://host:port or tls://host:port, several separated by commas")
	}
	if (cfg.User == "") != (cfg.Password == "") {
		r.fail(userName, "set only together with "+passwordName)
	}
	if cfg.Credentials != "" {
		if cfg.User != "" || cfg.Password != "" {
			r.fail(credentialsName, "not together with "+userName+" and "+passwordName)
		}
		// nats.go looks for the two only when it connects, and would then try again forever.
		if !strings.Contains(cfg.Credentials, "BEGIN NATS USER JWT") || !strings.Contains(cfg.Credentials, "BEGIN USER NKEY SEED") {
			r.fail(credentialsName, "expected the content of a credentials file of NATS (.creds)")
		}
	}
	return cfg
}

// natsAddresses reports whether raw is a list of addresses of NATS. All but the first may leave out the scheme.
func natsAddresses(raw string) bool {
	for i, entry := range strings.Split(raw, ",") {
		entry = strings.TrimSpace(entry)
		if i > 0 && !strings.Contains(entry, "://") {
			entry = "nats://" + entry
		}
		u, err := url.Parse(entry)
		if err != nil || (u.Scheme != "nats" && u.Scheme != "tls") || u.Hostname() == "" {
			return false
		}
	}
	return true
}

func LoadAPI() (API, error) {
	r := newReader()
	cfg := API{
		Common:      r.common(apiDatabase),
		HTTPAddr:    r.optional("NACHO_HTTP_ADDR", ":8080"),
		PublicURL:   r.publicURL(),
		NATS:        r.nats(),
		SecretKeys:  r.secretKeys(),
		WebDir:      r.required("NACHO_WEB_DIR"),
		ObjectStore: r.objectStore(),
		Push:        r.push(),
	}
	cfg.RateLimitFactor = r.factor("NACHO_RATE_LIMIT_FACTOR")
	cfg.TrustedProxies = r.proxies("NACHO_TRUSTED_PROXIES")
	cfg.Installation = r.installation()
	cfg.Captcha = r.captcha()
	cfg.SignIn = r.signIn()
	cfg.AppName = r.appName()
	cfg.LinkPreviews = r.switchOn("NACHO_LINK_PREVIEWS")
	cfg.OutboundIntegrations = r.switchOn("NACHO_OUTBOUND_INTEGRATIONS")
	cfg.Outbound = r.outbound()
	cfg.ClientErrorReports = r.switchOn("NACHO_CLIENT_ERROR_REPORTS")
	cfg.Calls = r.calls()
	cfg.Search = r.search()
	cfg.MCP = r.mcp()
	return cfg, r.err()
}

// indexPrefix is what OpenSearch takes as the beginning of a name.
var indexPrefix = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,62}$`)

// search reads the search engine; without its address the installation has none.
func (r *reader) search() Search {
	const urlName, prefixName = "NACHO_OPENSEARCH_URL", "NACHO_OPENSEARCH_INDEX_PREFIX"
	if r.optional(urlName, "") == "" {
		return Search{}
	}
	cfg := Search{
		URL:         r.endpoint(urlName, "http", "https"),
		User:        r.required("NACHO_OPENSEARCH_USER"),
		Password:    r.required("NACHO_OPENSEARCH_PASSWORD"),
		IndexPrefix: r.optional(prefixName, "nacho"),
	}
	if strings.Contains(cfg.User, ":") {
		r.fail("NACHO_OPENSEARCH_USER", "expected a name without a colon")
	}
	if !indexPrefix.MatchString(cfg.IndexPrefix) {
		r.fail(prefixName, "expected up to 63 lower-case letters, digits and hyphens, beginning with a letter or digit")
	}
	return cfg
}

// Limits of the media server's settings. LiveKit refuses a secret shorter than 32 characters.
const (
	callsSecretLength      = 32
	callsDefaultPeople     = 50
	callsMaxPeople         = 1000
	callsParticipantsRange = "expected a whole number from 2 to 1000"
)

// calls reads the media server of calls; without its public address the installation has none.
func (r *reader) calls() Calls {
	const publicName, maxName = "NACHO_CALLS_PUBLIC_URL", "NACHO_CALLS_MAX_PARTICIPANTS"
	if r.optional(publicName, "") == "" {
		return Calls{}
	}
	cfg := Calls{
		PublicURL: r.endpoint(publicName, "https"),
		APIURL:    r.endpoint("NACHO_CALLS_API_URL", "http", "https"),
		APIKey:    r.required("NACHO_CALLS_API_KEY"),
		APISecret: r.required("NACHO_CALLS_API_SECRET"),
	}
	if cfg.APISecret != "" && len(cfg.APISecret) < callsSecretLength {
		r.fail("NACHO_CALLS_API_SECRET", fmt.Sprintf("expected at least %d characters", callsSecretLength))
	}
	if strings.ContainsAny(cfg.APIKey, " \t\r\n:") {
		r.fail("NACHO_CALLS_API_KEY", "expected one word")
	}
	people, err := strconv.Atoi(r.optional(maxName, strconv.Itoa(callsDefaultPeople)))
	if err != nil || people < 2 || people > callsMaxPeople {
		r.fail(maxName, callsParticipantsRange)
	}
	cfg.MaxParticipants = people
	return cfg
}

// appNameLength is how many characters the name of the app may have: it stands under an icon and in the title
// of a window.
const appNameLength = 40

// appName reads the name under which browsers install the app; without the variable, the product name of the
// build applies. It is one line: no control characters and no line or paragraph separators, and no space of any
// kind at either end. The values schema of the chart says the same (.infra/values.schema.json).
func (r *reader) appName() string {
	const name = "NACHO_APP_NAME"
	value := r.optional(name, "")
	if value == "" {
		return ""
	}
	breaks := func(c rune) bool { return unicode.IsControl(c) || unicode.In(c, unicode.Zl, unicode.Zp) }
	if !utf8.ValidString(value) || value != strings.TrimSpace(value) || strings.ContainsFunc(value, breaks) ||
		utf8.RuneCountInString(value) > appNameLength {
		r.fail(name, fmt.Sprintf("expected one line of at most %d characters without spaces at either end", appNameLength))
		return ""
	}
	return value
}

func LoadRealtime() (Realtime, error) {
	r := newReader()
	cfg := Realtime{
		Common:    r.common(realtimeDatabase),
		HTTPAddr:  r.optional("NACHO_HTTP_ADDR", ":8080"),
		PublicURL: r.publicURL(),
		NATS:      r.nats(),
	}
	cfg.MaxConnections = int(r.count("NACHO_REALTIME_MAX_CONNECTIONS"))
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
		Common:       r.common(workerDatabase),
		PublicURL:    r.publicURL(),
		NATS:         r.nats(),
		SecretKeys:   r.secretKeys(),
		Mail:         r.mail(),
		ObjectStore:  r.objectStore(),
		Push:         r.push(),
		ClamdAddress: r.address("NACHO_CLAMD_ADDRESS"),
		Installation: r.installation(),
		LinkPreviews: r.switchOn("NACHO_LINK_PREVIEWS"),
		Outbound:     r.outbound(),
	}
	cfg.OutboundIntegrations = r.switchOn("NACHO_OUTBOUND_INTEGRATIONS")
	cfg.SignIn = r.signIn()
	cfg.Calls = r.calls()
	cfg.Search = r.search()
	return cfg, r.err()
}

// installation reads who may register, who may create Spaces and who the platform admins are
// (docs/specification.md 3.17, 5.3).
func (r *reader) installation() installation.Settings {
	return installation.Settings{
		Registration:   r.registration(),
		SpaceCreation:  r.spaceCreation(),
		PlatformAdmins: r.platformAdmins(),
	}
}

// maxPlatformAdmins bounds the list; it is compared with every request.
const maxPlatformAdmins = 100

// platformAdmins reads the addresses of the platform admins, separated by commas, in lower case
// (docs/specification.md 5.3). Empty: nobody.
func (r *reader) platformAdmins() installation.PlatformAdmins {
	const name = "NACHO_PLATFORM_ADMINS"
	raw := r.optional(name, "")
	if raw == "" {
		return nil
	}
	entries := strings.Split(raw, ",")
	if len(entries) > maxPlatformAdmins {
		r.fail(name, fmt.Sprintf("expected at most %d addresses", maxPlatformAdmins))
		return nil
	}
	var admins installation.PlatformAdmins
	for i, entry := range entries {
		address := strings.ToLower(strings.TrimSpace(entry))
		switch {
		case !adminAddress.MatchString(address):
			r.fail(name, fmt.Sprintf("entry %d is not an email address such as person@example.com", i+1))
		// The chart's schema compares the entries with their case: one that repeats another in another case is the
		// same address and counts once.
		case !slices.Contains(admins, address):
			admins = append(admins, address)
		}
	}
	return admins
}

// adminAddress is the shape of an entry of platformAdmins, the same pattern as in the chart's values schema
// (.infra/values.schema.json): one @, nothing around the address, a domain of labels separated by dots.
var adminAddress = regexp.MustCompile(`^[^\s@,<>"]+@[^\s@,<>".]+(\.[^\s@,<>".]+)+$`)

// registration reads who may register (docs/specification.md 3.17).
func (r *reader) registration() installation.Registration {
	const modeName, domainsName = "NACHO_REGISTRATION", "NACHO_REGISTRATION_DOMAINS"
	cfg := installation.Registration{
		Mode: installation.RegistrationMode(r.optional(modeName, string(installation.RegistrationOpen))),
	}
	raw := r.optional(domainsName, "")
	switch cfg.Mode {
	case installation.RegistrationOpen, installation.RegistrationOff:
		if raw != "" {
			r.fail(domainsName, "set only together with NACHO_REGISTRATION=domains")
		}
		return cfg
	case installation.RegistrationDomains:
	default:
		r.fail(modeName, "expected open, domains or off")
		return installation.Registration{Mode: installation.RegistrationOpen}
	}
	if raw == "" {
		r.fail(domainsName, "expected at least one e-mail domain with NACHO_REGISTRATION=domains")
		return cfg
	}
	for i, entry := range strings.Split(raw, ",") {
		domain := strings.ToLower(strings.TrimSpace(entry))
		switch {
		case !domainName(domain):
			r.fail(domainsName, fmt.Sprintf("entry %d is not a domain name such as example.com (ASCII, punycode for others)", i+1))
		case slices.Contains(cfg.Domains, domain):
			r.fail(domainsName, fmt.Sprintf("entry %d repeats an earlier one", i+1))
		default:
			cfg.Domains = append(cfg.Domains, domain)
		}
	}
	return cfg
}

// domainName reports whether domain is a domain name as an e-mail address ends in, in lower case: labels of
// ASCII letters, digits and hyphens, at least two of them, and a top label that is not a number.
func domainName(domain string) bool {
	if len(domain) > 253 {
		return false
	}
	labels := strings.Split(domain, ".")
	if len(labels) < 2 {
		return false
	}
	for _, label := range labels {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, c := range []byte(label) {
			if (c < 'a' || c > 'z') && (c < '0' || c > '9') && c != '-' {
				return false
			}
		}
	}
	_, err := strconv.Atoi(labels[len(labels)-1])
	return err != nil
}

// spaceCreation reads who may create Spaces.
func (r *reader) spaceCreation() installation.SpaceCreation {
	const name = "NACHO_SPACE_CREATION"
	setting := installation.SpaceCreation(r.optional(name, string(installation.SpaceCreationEveryone)))
	switch setting {
	case installation.SpaceCreationEveryone, installation.SpaceCreationPlatformAdmins:
		return setting
	default:
		r.fail(name, "expected everyone or platform-admins")
		return installation.SpaceCreationPlatformAdmins
	}
}

// factor reads a whole number from 1 to 1000; without the variable it is 1.
func (r *reader) factor(name string) int {
	value := r.optional(name, "1")
	n, err := strconv.Atoi(value)
	if err != nil || n < 1 || n > 1000 {
		r.fail(name, "expected a whole number from 1 to 1000")
		return 1
	}
	return n
}

// proxies reads a number of proxies from 0 to 10; without the variable it is 0.
func (r *reader) proxies(name string) int {
	n, err := strconv.Atoi(r.optional(name, "0"))
	if err != nil || n < 0 || n > 10 {
		r.fail(name, "expected a whole number from 0 to 10")
		return 0
	}
	return n
}

// count reads an optional whole number of zero or more; without a value it is 0.
func (r *reader) count(name string) int64 {
	value := r.optional(name, "0")
	n, err := strconv.ParseInt(value, 10, 64)
	if err != nil || n < 0 {
		r.fail(name, "expected a whole number of zero or more")
		return 0
	}
	return n
}

// address reads an optional host:port.
func (r *reader) address(name string) string {
	value := r.optional(name, "")
	if value == "" {
		return ""
	}
	host, port, err := net.SplitHostPort(value)
	if number, portErr := strconv.ParseUint(port, 10, 16); err != nil || host == "" || portErr != nil || number == 0 {
		r.fail(name, "expected host:port")
		return ""
	}
	return value
}

func LoadMigrate() (Migrate, error) {
	r := newReader()
	cfg := Migrate{
		LogLevel: r.logLevel(),
		Database: r.database("NACHO_MIGRATE_DB_USER", "NACHO_MIGRATE_DB_PASSWORD"),
	}
	cfg.Database.PoolSize = migrateDatabase.poolSize
	cfg.Database.Timeouts = migrateDatabase.timeouts
	cfg.Database.Timeouts.Lock = r.databaseTimeout("NACHO_MIGRATE_DB_LOCK_TIMEOUT", migrateDatabase.timeouts.Lock)
	return cfg, r.err()
}

// String keeps credentials out of anything that prints a Database by accident.
func (d Database) String() string {
	return fmt.Sprintf("%s@%s:%d/%s", d.User, d.Host, d.Port, d.Name)
}

// String keeps credentials out of anything that prints a NATS by accident.
func (n NATS) String() string {
	return n.URL
}
