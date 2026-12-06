// Command nacho-load puts a running Nacho under load and measures it against the targets of
// docs/spezifikation.md 4.1 (internal/loadtest). It is a tool for the developers and not part of the image;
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
	origin := flag.String("origin", "https://app.nacho.localhost:8443", "Origin der Anwendung")
	caFile := flag.String("ca", "", "Zertifizierungsstelle des Ingress (PEM), zusätzlich zu denen des Systems")
	connectTo := flag.String("connect", "", "host:port, unter dem der Ingress statt unter dem Host der Origin erreichbar ist")
	members := flag.Int("members", 1000, "Mitglieder des Space, jedes mit einer offenen Verbindung")
	senders := flag.Int("senders", 50, "Mitglieder, die schreiben")
	rate := flag.Float64("rate", 5, "Nachrichten je Sekunde, alle zusammen")
	duration := flag.Duration("duration", time.Minute, "Dauer der Last")
	readers := flag.Int("readers", 20, "Mitglieder, die lesen")
	readRate := flag.Float64("read-rate", 20, "lesende Aufrufe je Sekunde, alle zusammen")
	mentionEvery := flag.Duration("mention-every", 0, "so oft schreibt der Owner zusätzlich an @channel und benachrichtigt alle; 0 nie")
	concurrency := flag.Int("concurrency", 50, "wie viele Mitglieder zugleich angemeldet werden, beitreten und sich verbinden")
	reportFile := flag.String("report", "", "Bericht zusätzlich als JSON in diese Datei")
	strict := flag.Bool("strict", false, "auch scheitern, wenn ein Zielwert verfehlt ist")
	flag.Parse()

	target, err := url.Parse(*origin)
	if err != nil || target.Host == "" {
		return fmt.Errorf("-origin %q ist keine Adresse", *origin)
	}
	tlsConfig, err := tlsWith(*caFile)
	if err != nil {
		return err
	}
	dsn := os.Getenv("NACHO_LOAD_DATABASE_URL")
	if dsn == "" {
		return errors.New("NACHO_LOAD_DATABASE_URL fehlt")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	poolConfig, err := pgxpool.ParseConfig(dsn)
	if err != nil {
		// The parse error of pgx can quote the connection string with its password.
		return errors.New("NACHO_LOAD_DATABASE_URL ist keine gültige Verbindung")
	}
	poolConfig.MaxConns = int32(min(*concurrency, 50))
	pool, err := pgxpool.NewWithConfig(ctx, poolConfig)
	if err != nil {
		return fmt.Errorf("keine Verbindung zur Datenbank: %w", err)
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
		return errors.New("nicht bestanden: Fehler, abgebrochene Verbindungen oder fehlende Zustellungen")
	case missed && *strict:
		return errors.New("nicht bestanden: Zielwerte verfehlt")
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
			return nil, fmt.Errorf("%s enthält kein Zertifikat", caFile)
		}
	}
	return &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}, nil
}
