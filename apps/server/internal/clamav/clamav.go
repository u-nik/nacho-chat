// Package clamav checks files for known malware with clamd, the daemon of ClamAV, over its network
// protocol (docs/specification.md 5.10). A file goes there as a stream: it never lies on a disk of the
// worker.
package clamav

import (
	"bufio"
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"net"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// Verdict is what a scan says about a file.
type Verdict int

const (
	// Clean means clamd knows nothing bad in the file.
	Clean Verdict = iota
	// Infected means clamd found known malware.
	Infected
	// Unscannable means clamd could not look into the file: an encrypted archive, or one that unpacks into
	// more than its limits allow.
	Unscannable
)

func (v Verdict) String() string {
	switch v {
	case Clean:
		return "clean"
	case Infected:
		return "infected"
	case Unscannable:
		return "unscannable"
	}
	return "unknown"
}

// Result is the verdict and, unless the file is clean, the name clamd gave for it: a signature, or the
// heuristic that says why it could not look.
type Result struct {
	Verdict Verdict
	Name    string
}

const (
	// chunkSize is how much of a file goes to clamd in one piece of the stream.
	chunkSize = 64 << 10
	// maxAnswer bounds what is read of the answer of clamd: a line with a name.
	maxAnswer   = 4 << 10
	dialTimeout = 5 * time.Second
)

// What clamd reports as found although it is no malware: a file it could not look into. Without these
// alerts it would call such a file clean (clamd.conf: AlertEncrypted, AlertExceedsMax).
var unscannablePrefixes = []string{"Heuristics.Encrypted.", "Heuristics.Limits.Exceeded."}

// Client talks to one clamd, usually a Service in front of several. It counts its verdicts as a metric
// (prometheus.Collector).
type Client struct {
	address string
	dialer  net.Dialer
	scans   *prometheus.CounterVec
}

// New returns a client of the clamd at address (host:port).
func New(address string) *Client {
	scans := prometheus.NewCounterVec(prometheus.CounterOpts{
		Name: "nacho_file_scans_total",
		Help: "Files sent to clamd, by result: clean, infected, unscannable, or error when there is no verdict.",
	}, []string{"result"})
	// Every result from the start: a rate over a counter that appears late misses its first increase.
	for _, result := range []string{Clean.String(), Infected.String(), Unscannable.String(), "error"} {
		scans.WithLabelValues(result)
	}
	return &Client{address: address, dialer: net.Dialer{Timeout: dialTimeout}, scans: scans}
}

func (c *Client) Describe(ch chan<- *prometheus.Desc) { c.scans.Describe(ch) }

func (c *Client) Collect(ch chan<- prometheus.Metric) { c.scans.Collect(ch) }

// Address is where the client finds clamd.
func (c *Client) Address() string {
	return c.address
}

// Scan sends what r reads to clamd and returns its verdict. An error means the file was not checked:
// clamd could not be reached, it gave up, or it answered something this client does not know.
func (c *Client) Scan(ctx context.Context, r io.Reader) (Result, error) {
	result, err := c.scan(ctx, r)
	if err != nil {
		c.scans.WithLabelValues("error").Inc()
	} else {
		c.scans.WithLabelValues(result.Verdict.String()).Inc()
	}
	return result, err
}

func (c *Client) scan(ctx context.Context, r io.Reader) (Result, error) {
	conn, err := c.dialer.DialContext(ctx, "tcp", c.address)
	if err != nil {
		return Result{}, fmt.Errorf("connect to clamd: %w", err)
	}
	defer func() { _ = conn.Close() }()
	if deadline, ok := ctx.Deadline(); ok {
		if err := conn.SetDeadline(deadline); err != nil {
			return Result{}, fmt.Errorf("set deadline: %w", err)
		}
	}
	// A context that ends otherwise ends what the connection waits for, too.
	stop := context.AfterFunc(ctx, func() { _ = conn.SetDeadline(time.Unix(1, 0)) })
	defer stop()

	sent := send(conn, r)
	if sent != nil && !errors.Is(sent, errConnection) {
		// The file could not be read to its end; clamd still waits for the rest and judges nothing.
		return Result{}, sent
	}
	// clamd may stop reading early and still answer, for example when the stream is longer than it takes.
	answer, err := readAnswer(conn)
	if err != nil {
		if sent != nil {
			return Result{}, sent
		}
		return Result{}, err
	}
	result, err := parse(answer)
	if err != nil {
		return Result{}, err
	}
	if sent != nil && result.Verdict != Infected {
		// clamd saw only a part of the file: what it found there counts, that it found nothing does not.
		return Result{}, sent
	}
	return result, nil
}

// errConnection marks a failure to write to clamd, as opposed to one to read the file.
var errConnection = errors.New("clamd stopped reading")

// send writes the command and r as a stream: pieces with their length in front, then a piece of length 0.
func send(conn net.Conn, r io.Reader) error {
	if _, err := io.WriteString(conn, "zINSTREAM\x00"); err != nil {
		return fmt.Errorf("%w: %w", errConnection, err)
	}
	buf := make([]byte, 4+chunkSize)
	for {
		n, readErr := fill(r, buf[4:])
		if n > 0 {
			binary.BigEndian.PutUint32(buf, uint32(n))
			if _, err := conn.Write(buf[:4+n]); err != nil {
				return fmt.Errorf("%w: %w", errConnection, err)
			}
		}
		if errors.Is(readErr, io.EOF) {
			break
		}
		if readErr != nil {
			return fmt.Errorf("read file: %w", readErr)
		}
	}
	if _, err := conn.Write(make([]byte, 4)); err != nil {
		return fmt.Errorf("%w: %w", errConnection, err)
	}
	return nil
}

// fill reads into buf until it is full or r fails. Unlike io.ReadFull it passes on what r says: only io.EOF
// is the end of the file. A body from the object store that breaks off says io.ErrUnexpectedEOF, which
// io.ReadFull also says for a last piece that is merely short.
func fill(r io.Reader, buf []byte) (int, error) {
	n := 0
	for n < len(buf) {
		m, err := r.Read(buf[n:])
		n += m
		if err != nil {
			return n, err
		}
	}
	return n, nil
}

// readAnswer reads the answer of clamd up to the NUL that ends it.
func readAnswer(conn net.Conn) (string, error) {
	answer, err := bufio.NewReader(io.LimitReader(conn, maxAnswer)).ReadString(0)
	if err != nil && (answer == "" || !errors.Is(err, io.EOF)) {
		return "", fmt.Errorf("read answer of clamd: %w", err)
	}
	return strings.TrimSpace(strings.TrimSuffix(answer, "\x00")), nil
}

// parse reads an answer such as "stream: OK", "stream: Eicar-Test-Signature FOUND" or
// "INSTREAM size limit exceeded. ERROR".
func parse(answer string) (Result, error) {
	rest, ok := strings.CutPrefix(answer, "stream: ")
	if !ok {
		return Result{}, fmt.Errorf("clamd: %q", answer)
	}
	if rest == "OK" {
		return Result{Verdict: Clean}, nil
	}
	name, found := strings.CutSuffix(rest, " FOUND")
	if !found || name == "" {
		return Result{}, fmt.Errorf("clamd: %q", answer)
	}
	for _, prefix := range unscannablePrefixes {
		if strings.HasPrefix(name, prefix) {
			return Result{Verdict: Unscannable, Name: name}, nil
		}
	}
	return Result{Verdict: Infected, Name: name}, nil
}
