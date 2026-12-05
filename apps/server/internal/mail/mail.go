// Package mail sends the e-mails of the application: invitations and the notices owners of a space get.
// Keycloak sends its own (verification, password reset). Messages are plain text; what they say is decided
// next to the feature that sends them.
package mail

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"strconv"
	"strings"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/secret"
)

// Message is one e-mail to one recipient.
type Message struct {
	To      string
	Subject string
	// Body is plain text with \n as line break.
	Body string
}

// Sender delivers a message or says why not. An error means nothing was accepted; the caller may try again.
type Sender interface {
	Send(ctx context.Context, message Message) error
}

// Security says how the connection to the mail server is protected.
type Security string

const (
	// StartTLS upgrades a plain connection and refuses to go on if the server does not offer that.
	StartTLS Security = "starttls"
	// TLS speaks TLS from the first byte (port 465).
	TLS Security = "tls"
	// None sends in the clear: for the mail catcher of the local cluster only.
	None Security = "none"
)

type Config struct {
	Host     string
	Port     uint16
	Security Security
	// User and Password are both empty for a server that takes mail without sign-in.
	User     string
	Password string
	// From is the bare address the application sends from, FromName what recipients see next to it.
	From     string
	FromName string
}

const sendTimeout = 30 * time.Second

type SMTP struct {
	config Config
	now    func() time.Time
}

func NewSMTP(config Config) *SMTP {
	return &SMTP{config: config, now: time.Now}
}

func singleLine(value string) bool {
	return !strings.ContainsAny(value, "\r\n")
}

// encode builds the message as it goes over the wire. Header values come from people (names of spaces),
// so anything that could start a header of its own is refused before it gets here.
func (s *SMTP) encode(message Message) ([]byte, error) {
	to, err := mail.ParseAddress(message.To)
	if err != nil || to.Address != message.To {
		return nil, errors.New("mail: recipient is not a bare address")
	}
	if !singleLine(message.Subject) || !singleLine(s.config.FromName) {
		return nil, errors.New("mail: header value spans several lines")
	}
	from := mail.Address{Name: s.config.FromName, Address: s.config.From}
	_, domain, _ := strings.Cut(s.config.From, "@")

	var out bytes.Buffer
	header := func(name, value string) { out.WriteString(name + ": " + value + "\r\n") }
	header("From", from.String())
	header("To", message.To)
	header("Subject", mime.QEncoding.Encode("utf-8", message.Subject))
	header("Date", s.now().Format(time.RFC1123Z))
	header("Message-ID", "<"+secret.RandomString(24)+"@"+domain+">")
	// Tells mail servers and vacation responders that no person waits for an answer.
	header("Auto-Submitted", "auto-generated")
	header("MIME-Version", "1.0")
	header("Content-Type", "text/plain; charset=utf-8")
	header("Content-Transfer-Encoding", "quoted-printable")
	out.WriteString("\r\n")

	body := quotedprintable.NewWriter(&out)
	if _, err := body.Write([]byte(strings.ReplaceAll(message.Body, "\n", "\r\n"))); err != nil {
		return nil, err
	}
	if err := body.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func (s *SMTP) Send(ctx context.Context, message Message) error {
	payload, err := s.encode(message)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, sendTimeout)
	defer cancel()

	address := net.JoinHostPort(s.config.Host, strconv.Itoa(int(s.config.Port)))
	var dialer net.Dialer
	conn, err := dialer.DialContext(ctx, "tcp", address)
	if err != nil {
		return fmt.Errorf("mail: connect to server: %w", err)
	}
	// net/smtp knows no context; the deadline of the connection bounds every step instead.
	if deadline, ok := ctx.Deadline(); ok {
		if err := conn.SetDeadline(deadline); err != nil {
			_ = conn.Close()
			return fmt.Errorf("mail: set deadline: %w", err)
		}
	}
	tlsConfig := &tls.Config{ServerName: s.config.Host, MinVersion: tls.VersionTLS12}
	if s.config.Security == TLS {
		conn = tls.Client(conn, tlsConfig)
	}
	client, err := smtp.NewClient(conn, s.config.Host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("mail: greet server: %w", err)
	}
	defer func() { _ = client.Close() }()

	if s.config.Security == StartTLS {
		if err := client.StartTLS(tlsConfig); err != nil {
			return fmt.Errorf("mail: start tls: %w", err)
		}
	}
	if s.config.User != "" {
		// PlainAuth itself refuses to send the password over a connection without TLS.
		if err := client.Auth(smtp.PlainAuth("", s.config.User, s.config.Password, s.config.Host)); err != nil {
			return fmt.Errorf("mail: sign in at server: %w", err)
		}
	}
	if err := client.Mail(s.config.From); err != nil {
		return fmt.Errorf("mail: sender refused: %w", err)
	}
	if err := client.Rcpt(message.To); err != nil {
		return fmt.Errorf("mail: recipient refused: %w", err)
	}
	data, err := client.Data()
	if err != nil {
		return fmt.Errorf("mail: start message: %w", err)
	}
	if _, err := data.Write(payload); err != nil {
		return fmt.Errorf("mail: write message: %w", err)
	}
	if err := data.Close(); err != nil {
		return fmt.Errorf("mail: finish message: %w", err)
	}
	// The server has taken the message; a failed goodbye must not send it a second time.
	_ = client.Quit()
	return nil
}
