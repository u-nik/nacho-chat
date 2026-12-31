//go:build integration

// Package testenv gives integration tests a real PostgreSQL database with the schema of this build, a
// connection to NATS and a bucket in an S3 object store. dev/scripts/integration.sh starts all three and
// sets the variables read here; run the tests with `task test:integration`.
package testenv

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/nats-io/nats.go"

	"github.com/u-nik/nacho-chat/apps/server/internal/config"
	"github.com/u-nik/nacho-chat/apps/server/internal/db"
	"github.com/u-nik/nacho-chat/apps/server/internal/lockorder"
	"github.com/u-nik/nacho-chat/apps/server/internal/migrate"
	"github.com/u-nik/nacho-chat/apps/server/internal/opensearch"
	"github.com/u-nik/nacho-chat/apps/server/internal/searchengine"
	"github.com/u-nik/nacho-chat/apps/server/internal/storage"
)

const (
	migrateRole = "nacho_migrate"
	// The roles exist only in the throwaway server of the test run.
	rolePassword = "nacho-test"
	// roleLock serialises role creation: packages run in parallel and roles belong to the whole server.
	roleLock = 7242001
)

// sharedTransport is http.DefaultTransport without its CloseIdleConnections. All tests of a package share the
// connections of that transport, those to the object store among them, and httptest.Server.Close closes the idle ones at
// the end of each test with a server. A connection is idle from the moment its answer has arrived, before whoever asked
// has it: the end of one test would fail a request of another ("http: CloseIdleConnections called").
type sharedTransport struct{ http.RoundTripper }

func init() { http.DefaultTransport = sharedTransport{http.DefaultTransport} }

func env(t *testing.T, name string) string {
	t.Helper()
	value := os.Getenv(name)
	if value == "" {
		t.Fatalf("%s is not set; run the integration tests with `task test:integration`", name)
	}
	return value
}

// Admin is the superuser of the test server. The application never runs with a login like this.
func Admin(t *testing.T) config.Database {
	t.Helper()
	port, err := strconv.ParseUint(env(t, "NACHO_TEST_DB_PORT"), 10, 16)
	if err != nil {
		t.Fatalf("NACHO_TEST_DB_PORT: %v", err)
	}
	return config.Database{
		Host:     env(t, "NACHO_TEST_DB_HOST"),
		Port:     uint16(port),
		Name:     "postgres",
		User:     "postgres",
		Password: env(t, "NACHO_TEST_DB_ADMIN_PASSWORD"),
		SSLMode:  "disable",
	}
}

// DB is a database of its own for one test, set up the way the chart does it: owned by the migration
// role, migrated by it, used through the application role.
type DB struct {
	// Pool is connected as the application role.
	Pool    *pgxpool.Pool
	App     config.Database
	Migrate config.Database
	// anyOrder is set by AnyOrder.
	anyOrder bool
}

// AnyOrder lets the transactions of this test lock their rows in any order: for a test that calls single queries on
// purpose, without what the server locks before them.
func (d *DB) AnyOrder() { d.anyOrder = true }

// templateDB is the database this test binary migrated once; every test gets a copy of it, which takes a fraction
// of the time migrating takes. It stays until the throwaway server of the test run goes. A copy lacks settings and
// grants on the database itself (alter database, grant … on database), such as the CONNECT of 00103: here, the
// application role comes in through PUBLIC.
var templateDB struct {
	sync.Mutex
	name   string
	schema lockorder.Schema
}

// migrated returns the name of the database with the schema of this build, migrated by the migration role on the
// first call. conn is a connection of the superuser.
func migrated(ctx context.Context, t *testing.T, conn *pgx.Conn, admin config.Database) string {
	t.Helper()
	templateDB.Lock()
	defer templateDB.Unlock()
	if templateDB.name != "" {
		return templateDB.name
	}
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatal(err)
	}
	name := "nacho_template_" + hex.EncodeToString(suffix)
	quoted := pgx.Identifier{name}.Sanitize()
	// The cluster of the chart sorts and folds case by code point (locale C, what CloudNativePG sets up).
	// The image of the tests would otherwise bring a locale of its own, and what only fails in production,
	// such as lower() leaving "Ö" as it is, would pass here. The copies keep the locale.
	if _, err := conn.Exec(ctx, "create database "+quoted+" owner "+migrateRole+" template template0 locale 'C'"); err != nil {
		t.Fatalf("create template database: %v", err)
	}
	cfg := admin
	cfg.Name, cfg.User, cfg.Password = name, migrateRole, rolePassword
	if err := migrate.Run(ctx, cfg); err != nil {
		t.Fatalf("migrate template database: %v", err)
	}
	schema, err := lockSchema(ctx, cfg)
	if err != nil {
		t.Fatalf("read schema of template database: %v", err)
	}
	// A database is copied only while nobody is connected to it.
	if _, err := conn.Exec(ctx, "alter database "+quoted+" allow_connections false"); err != nil {
		t.Fatalf("close template database: %v", err)
	}
	if _, err := conn.Exec(ctx, "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1", name); err != nil {
		t.Fatalf("end connections to template database: %v", err)
	}
	templateDB.name, templateDB.schema = name, schema
	return name
}

// lockSchema reads what the check of the locks has to know of the schema.
func lockSchema(ctx context.Context, cfg config.Database) (lockorder.Schema, error) {
	conn, err := pgx.Connect(ctx, db.DSN(cfg, "nacho-test-schema"))
	if err != nil {
		return lockorder.Schema{}, err
	}
	defer func() { _ = conn.Close(ctx) }()
	return lockorder.ReadSchema(ctx, conn)
}

// Database makes the database of one test. configure changes how the application role connects, such as the size of its
// pool and its timeouts; without it nothing is limited.
func Database(t *testing.T, configure ...func(*config.Database)) *DB {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()

	admin := Admin(t)
	conn, err := pgx.Connect(ctx, db.DSN(admin, "nacho-test"))
	if err != nil {
		t.Fatalf("connect to test server: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })

	exec := func(statement string, args ...any) {
		t.Helper()
		if _, err := conn.Exec(ctx, statement, args...); err != nil {
			t.Fatalf("%s: %v", statement, err)
		}
	}
	exec("select pg_advisory_lock($1)", roleLock)
	for _, role := range []string{migrateRole, db.AppRole} {
		var exists bool
		if err := conn.QueryRow(ctx, "select exists (select from pg_roles where rolname = $1)", role).Scan(&exists); err != nil {
			t.Fatalf("look up role %s: %v", role, err)
		}
		if !exists {
			exec("create role " + pgx.Identifier{role}.Sanitize() + " login password '" + rolePassword + "'")
		}
	}
	exec("select pg_advisory_unlock($1)", roleLock)

	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatal(err)
	}
	name := pgx.Identifier{"nacho_test_" + hex.EncodeToString(suffix)}
	template := pgx.Identifier{migrated(ctx, t, conn, admin)}
	exec("create database " + name.Sanitize() + " owner " + migrateRole + " template " + template.Sanitize())
	t.Cleanup(func() {
		if _, err := conn.Exec(context.Background(), "drop database if exists "+name.Sanitize()+" with (force)"); err != nil {
			t.Errorf("drop test database: %v", err)
		}
	})

	result := &DB{Migrate: admin, App: admin}
	result.Migrate.Name, result.Migrate.User, result.Migrate.Password = name[0], migrateRole, rolePassword
	result.App.Name, result.App.User, result.App.Password = name[0], db.AppRole, rolePassword
	for _, change := range configure {
		change(&result.App)
	}

	// Every transaction on the pool locks its rows in the order of lockorder.Order, or the test fails (AnyOrder).
	locks := lockorder.NewWatch(lockorder.Order, templateDB.schema)
	t.Cleanup(func() {
		if result.anyOrder {
			return
		}
		for _, violation := range locks.Violations() {
			t.Errorf("order of locks: %s", violation)
		}
	})
	result.Pool, err = db.Open(ctx, result.App, "nacho-test", locks)
	if err != nil {
		t.Fatalf("open test database: %v", err)
	}
	t.Cleanup(result.Pool.Close)
	return result
}

// Owner connects as the role that owns the tables. Row-level security does not apply to it, so a test can
// put rows of several spaces in place and look at what the application left behind. The application never
// runs with this login.
func (d *DB) Owner(t *testing.T) *pgx.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	conn, err := pgx.Connect(ctx, db.DSN(d.Migrate, "nacho-test-owner"))
	if err != nil {
		t.Fatalf("connect as owner: %v", err)
	}
	t.Cleanup(func() { _ = conn.Close(context.Background()) })
	return conn
}

// NATSURL is where the NATS server of the test run listens.
func NATSURL(t *testing.T) string {
	t.Helper()
	return env(t, "NACHO_TEST_NATS_URL")
}

// NATS connects to the NATS server of the test run.
func NATS(t *testing.T) *nats.Conn {
	t.Helper()
	conn, err := nats.Connect(NATSURL(t), nats.Name("nacho-test"))
	if err != nil {
		t.Fatalf("connect to NATS: %v", err)
	}
	t.Cleanup(conn.Close)
	return conn
}

// ClamdAddress is where the clamd of the test run listens: with the settings of the chart and only the
// signature of the test file EICAR (dev/scripts/integration.sh).
func ClamdAddress(t *testing.T) string {
	t.Helper()
	return env(t, "NACHO_TEST_CLAMD_ADDRESS")
}

// SearchEngine is the OpenSearch of the test run for this test alone: its indices have a prefix of their own and go with
// the test.
func SearchEngine(t *testing.T) *searchengine.Engine {
	t.Helper()
	return SearchEngineAt(t, env(t, "NACHO_TEST_OPENSEARCH_URL"))
}

// SearchEngineAt is SearchEngine at another address, such as that of a proxy a test puts before it.
func SearchEngineAt(t *testing.T, address string) *searchengine.Engine {
	t.Helper()
	at, err := url.Parse(address)
	if err != nil {
		t.Fatalf("address of OpenSearch: %v", err)
	}
	direct, err := url.Parse(env(t, "NACHO_TEST_OPENSEARCH_URL"))
	if err != nil {
		t.Fatalf("NACHO_TEST_OPENSEARCH_URL: %v", err)
	}
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatal(err)
	}
	prefix := "test-" + hex.EncodeToString(suffix)
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
		defer cancel()
		if err := searchengine.New(opensearch.New(opensearch.Config{URL: direct}), prefix).RemoveOthers(ctx, ""); err != nil {
			t.Errorf("remove the indices of the test: %v", err)
		}
	})
	return searchengine.New(opensearch.New(opensearch.Config{URL: at}), prefix)
}

// LoseShards makes an index one whose shards are nowhere, as when the disk that held them is lost. Its name, its aliases
// and what it notes of itself stay. It is made anew for that: a node does not reliably give up shards it once held.
func LoseShards(t *testing.T, index string) {
	t.Helper()
	address, err := url.Parse(env(t, "NACHO_TEST_OPENSEARCH_URL"))
	if err != nil {
		t.Fatalf("NACHO_TEST_OPENSEARCH_URL: %v", err)
	}
	client := opensearch.New(opensearch.Config{URL: address})
	type definition struct {
		Aliases  map[string]any            `json:"aliases"`
		Mappings map[string]any            `json:"mappings"`
		Settings map[string]map[string]any `json:"settings"`
	}
	var found map[string]definition
	if err := client.Do(t.Context(), http.MethodGet, index, nil, nil, &found); err != nil {
		t.Fatalf("read index: %v", err)
	}
	lost := found[index]
	settings := lost.Settings["index"]
	for _, own := range []string{"uuid", "creation_date", "provided_name", "version"} {
		delete(settings, own) // OpenSearch gives these itself
	}
	settings["routing"] = map[string]any{"allocation": map[string]any{"require": map[string]any{"_name": "nobody"}}}
	if err := client.Do(t.Context(), http.MethodDelete, index, nil, nil, nil); err != nil {
		t.Fatalf("remove index: %v", err)
	}
	if err := client.Do(t.Context(), http.MethodPut, index, url.Values{"wait_for_active_shards": {"0"}}, lost, nil); err != nil {
		t.Fatalf("make index without shards: %v", err)
	}
}

// objectStoreBucket is shared by all tests of a run: every object gets a random key, so they do not meet.
const objectStoreBucket = "nacho-test"

// ObjectStore returns the bucket of the test run, prepared the way api prepares the one of the chart:
// it exists, and pages of the given origins may upload into it, until the next test prepares it for its own: a test about
// that takes NewBucket. Browsers reach the object store of the tests under the same address as the server does.
func ObjectStore(t *testing.T, origins ...string) *storage.Store {
	t.Helper()
	store := storage.New(objectStore(t, objectStoreBucket))
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := store.Prepare(ctx, origins); err != nil {
		t.Fatalf("prepare bucket: %v", err)
	}
	return store
}

// NewBucket names a bucket in the object store of the test run that does not exist yet, for a test about who sets
// it up, or about a setting of the bucket.
func NewBucket(t *testing.T) storage.Config {
	t.Helper()
	suffix := make([]byte, 8)
	if _, err := rand.Read(suffix); err != nil {
		t.Fatal(err)
	}
	return objectStore(t, objectStoreBucket+"-"+hex.EncodeToString(suffix))
}

func objectStore(t *testing.T, bucket string) storage.Config {
	t.Helper()
	endpoint, err := url.Parse(env(t, "NACHO_TEST_S3_ENDPOINT"))
	if err != nil {
		t.Fatalf("NACHO_TEST_S3_ENDPOINT: %v", err)
	}
	return storage.Config{
		Endpoint:  endpoint,
		PublicURL: endpoint,
		Region:    "us-east-1",
		Bucket:    bucket,
		AccessKey: env(t, "NACHO_TEST_S3_ACCESS_KEY"),
		SecretKey: env(t, "NACHO_TEST_S3_SECRET_KEY"),
	}
}
