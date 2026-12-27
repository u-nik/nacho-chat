// Command nacho-load puts a running Nacho under load and measures it against the targets of
// docs/specification.md 4.1 (internal/loadtest). It is a tool for the developers and not part of the image;
// `task test:load` runs it against the local cluster. The database comes from NACHO_LOAD_DATABASE_URL, a
// connection with the login of the application; its password may come from PGPASSWORD.
package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/u-nik/nacho-chat/apps/server/internal/loadtest"
)

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func run() error {
	origin := flag.String("origin", "https://app.nacho.localhost:8443", "origin of the application")
	caFile := flag.String("ca", "", "certificate authority of the ingress (PEM), in addition to those of the system")
	connectTo := flag.String("connect", "", "host:port at which the ingress is reachable instead of at the host of the origin")
	members := flag.Int("members", 1000, "members of the Space, each with an open connection")
	senders := flag.Int("senders", 50, "members who write")
	rate := flag.Float64("rate", 5, "messages per second, all together")
	duration := flag.Duration("duration", time.Minute, "duration of the load")
	readers := flag.Int("readers", 20, "members who read")
	readRate := flag.Float64("read-rate", 20, "read calls per second, all together")
	mentionEvery := flag.Duration("mention-every", 0, "how often the owner additionally writes to @channel and notifies everyone; 0 never")
	concurrency := flag.Int("concurrency", 50, "how many members are signed in, join and connect at the same time")
	workflow := flag.String("workflow", "", `a workflow in the channel that starts on a keyword: "quiet" matches no message, "answer" every one and replies in its thread; empty for none`)
	imported := flag.Int("import", 0, "messages that the import of a Slack workspace writes into another Space during the load; 0 for none")
	reportFile := flag.String("report", "", "also write the report as JSON to this file")
	strict := flag.Bool("strict", false, "also fail when a target is missed")
	flag.Parse()

	target, err := url.Parse(*origin)
	if err != nil || target.Host == "" {
		return fmt.Errorf("-origin %q is not an address", *origin)
	}
	tlsConfig, err := tlsWith(*caFile)
	if err != nil {
		return err
	}
	dsn := os.Getenv("NACHO_LOAD_DATABASE_URL")
	if dsn == "" {
		return errors.New("NACHO_LOAD_DATABASE_URL is missing")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	poolConfig, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		// The parse error of pgx can quote the connection string with its password.
		return errors.New("NACHO_LOAD_DATABASE_URL is not a valid connection")
	}
	poolConfig.MaxConns = int32(min(*concurrency, 50))
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return fmt.Errorf("no connection to the database: %w", err)
	}
	defer pool.Close()

	transport := func(http2 bool) *http.Transport {
		t := http.DefaultTransport.(*http.Transport).Clone()
		t.TLSClientConfig = tlsConfig.Clone()
		t.MaxIdleConnsPerHost = *concurrency
		t.ForceAttemptHTTP2 = http2
		if *connectTo != "" {
			// Same URL, Host and certificate as for a browser; only the address the socket goes to differs.
			dialer := &net.Dialer{Timeout: 10 * time.Second, KeepAlive: 30 * time.Second}
			t.DialContext = func(ctx context.Context, network, _ string) (net.Conn, error) {
				return dialer.DialContext(ctx, network, *connectTo)
			}
		}
		if !http2 {
			// A WebSocket needs HTTP/1.1; offered HTTP/2, Traefik would pick it.
			t.TLSClientConfig.NextProtos = []string{"http/1.1"}
		}
		return t
	}
	cfg := loadtest.Config{
		Origin:       target,
		API:          &http.Client{Transport: transport(true), Timeout: 30 * time.Second},
		WebSocket:    &http.Client{Transport: transport(false)},
		Pool:         pool,
		Members:      *members,
		Senders:      *senders,
		Rate:         *rate,
		Duration:     *duration,
		Readers:      *readers,
		ReadRate:     *readRate,
		MentionEvery: *mentionEvery,
		Workflow:     *workflow,
		Import:       *imported,
		Concurrency:  *concurrency,
		Logf: func(format string, args ...any) {
			fmt.Printf("%s  %s\n", time.Now().Format("15:04:05"), fmt.Sprintf(format, args...))
		},
	}
	report, err := loadtest.Run(ctx, cfg)
	if err != nil {
		return err
	}
	if *reportFile != "" {
		raw, err := json.MarshalIndent(report, "", "  ")
		if err != nil {
			return err
		}
		if err := os.WriteFile(*reportFile, raw, 0o644); err != nil {
			return err
		}
	}
	failed, missed := loadtest.Print(os.Stdout, report)
	switch {
	case failed:
		return errors.New("failed: errors, broken connections or missing deliveries")
	case missed && *strict:
		return errors.New("failed: targets missed")
	}
	return nil
}

// tlsWith trusts the system and, if given, the authority in caFile.
func tlsWith(caFile string) (*tls.Config, error) {
	pool, err := x509.SystemCertPool()
	if err != nil {
		pool = x509.NewCertPool()
	}
	if caFile != "" {
		pem, err := os.ReadFile(caFile)
		if err != nil {
			return nil, err
		}
		if !pool.AppendCertsFromPEM(pem) {
			return nil, fmt.Errorf("%s contains no certificate", caFile)
		}
	}
	return &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}, nil
}
