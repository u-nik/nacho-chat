// Package mail sends the e-mails of the application: invitations, the notices owners of a space get and
// what somebody has not read; the sign-in's own go through auth (mails.go). What a message says
// is decided next to the feature that sends it, as a Letter; this package turns it into plain text and
// HTML and loads nothing from elsewhere into either.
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
	"net/textproto"
	"regexp"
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
	// HTML says the same as Body for mail programs that show HTML; empty for a message of text alone.
	HTML string
}

// Sender delivers a message or says why not. An error means nothing was accepted; the caller may try again
// unless Permanent says that trying again is pointless. A server that was handed the whole message and never said what
// became of it counts as one that did not accept it.
type Sender interface {
	Send(ctx context.Context, message Message) error
}

// Refused is the answer of a mail server that does not take what one step of the conversation offers. It
// carries the reply code and the enhanced status code only: the text of a reply often repeats the address
// of the recipient, which has no place in a log or in the job queue.
type Refused struct {
	// Step names what was refused: StepRecipient, StepMessage, or an earlier step such as "sender".
	Step string
	Code int
	// Status is the enhanced status code of the reply (RFC 3463), such as "5.1.1"; empty if the server
	// gave none.
	Status string
}

func (e *Refused) Error() string {
	if e.Status == "" {
		return fmt.Sprintf("mail: server refused %s with code %d", e.Step, e.Code)
	}
	return fmt.Sprintf("mail: server refused %s with code %d (%s)", e.Step, e.Code, e.Status)
}

const (
	StepRecipient = "recipient"
	StepMessage   = "message"
)

// deadAddress lists the enhanced status codes with which a server says that the address itself is the
// reason: no such mailbox, no such domain, not an address, moved without forwarding, a domain that takes
// no mail, a mailbox that is closed.
var deadAddress = map[string]bool{
	"5.1.1": true, "5.1.2": true, "5.1.3": true, "5.1.6": true, "5.1.10": true, "5.2.1": true,
}

// Permanent reports whether err says that this address will never take the message: the server refused
// the recipient for good and named the address as the reason. Everything else may pass later. That
// includes a 5xx without such a reason: servers answer the recipient with one as well when they do not
// like the sender, the relay or the quota, which is ours to fix and must not cost the messages of that time.
func Permanent(err error) bool {
	var refused *Refused
	if !errors.As(err, &refused) {
		return false
	}
	return refused.Step == StepRecipient && refused.Code >= 500 && refused.Code <= 599 && deadAddress[refused.Status]
}

// enhancedStatus matches the status code a reply starts with, if the server gives one.
var enhancedStatus = regexp.MustCompile(`^[245]\.\d{1,3}\.\d{1,3}\b`)

// refusal turns the failure of one step into an error that is safe to log.
func refusal(step string, err error) error {
	var reply *textproto.Error
	if errors.As(err, &reply) {
		return &Refused{Step: step, Code: reply.Code, Status: enhancedStatus.FindString(reply.Msg)}
	}
	return fmt.Errorf("mail: %s: %w", step, err)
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

const (
	sendTimeout = 30 * time.Second
	// answerWait is how long a cancelled Send still waits for the server to say whether it took a message it has been
	// handed in full.
	answerWait = 6 * time.Second
)

type SMTP struct {
	config Config
	now    func() time.Time
	// answerWait is the constant of that name; tests shorten it.
	answerWait time.Duration
}

func NewSMTP(config Config) *SMTP {
	return &SMTP{config: config, now: time.Now, answerWait: answerWait}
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
	if message.HTML == "" {
		header("Content-Type", "text/plain; charset=utf-8")
		header("Content-Transfer-Encoding", "quoted-printable")
		out.WriteString("\r\n")
		if err := writeQuoted(&out, message.Body); err != nil {
			return nil, err
		}
		return out.Bytes(), nil
	}
	// Both versions of the same letter; a mail program shows the last one it can, so the HTML comes last.
	boundary := "nacho-" + secret.RandomString(24)
	header("Content-Type", `multipart/alternative; boundary="`+boundary+`"`)
	for _, part := range []struct{ kind, content string }{{"text/plain", message.Body}, {"text/html", message.HTML}} {
		out.WriteString("\r\n--" + boundary + "\r\n")
		header("Content-Type", part.kind+"; charset=utf-8")
		header("Content-Transfer-Encoding", "quoted-printable")
		out.WriteString("\r\n")
		if err := writeQuoted(&out, part.content); err != nil {
			return nil, err
		}
	}
	out.WriteString("\r\n--" + boundary + "--\r\n")
	return out.Bytes(), nil
}

// writeQuoted writes text with \n as line break the way it goes over the wire.
func writeQuoted(out *bytes.Buffer, text string) error {
	body := quotedprintable.NewWriter(out)
	if _, err := body.Write([]byte(strings.ReplaceAll(text, "\n", "\r\n"))); err != nil {
		return err
	}
	return body.Close()
}

// Send hands the message to the mail server. When ctx is cancelled, it breaks off at once as long as the server does not
// have all of the message. After that it waits a little for the answer: a message the server took must not go out a
// second time.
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
	// Cancelling reaches the connection the same way. TLS wraps it, and its deadline holds there as well.
	wire := conn
	release := context.AfterFunc(ctx, func() { _ = wire.SetDeadline(time.Now()) })
	defer func() { release() }()
	tlsConfig := &tls.Config{ServerName: s.config.Host, MinVersion: tls.VersionTLS12}
	if s.config.Security == TLS {
		conn = tls.Client(conn, tlsConfig)
	}
	client, err := smtp.NewClient(conn, s.config.Host)
	if err != nil {
		_ = conn.Close()
		return refusal("greeting", err)
	}
	defer func() { _ = client.Close() }()

	if s.config.Security == StartTLS {
		if err := client.StartTLS(tlsConfig); err != nil {
			return refusal("start of tls", err)
		}
	}
	if s.config.User != "" {
		// PlainAuth itself refuses to send the password over a connection without TLS.
		if err := client.Auth(smtp.PlainAuth("", s.config.User, s.config.Password, s.config.Host)); err != nil {
			return refusal("sign-in", err)
		}
	}
	if err := client.Mail(s.config.From); err != nil {
		return refusal("sender", err)
	}
	if err := client.Rcpt(message.To); err != nil {
		return refusal(StepRecipient, err)
	}
	data, err := client.Data()
	if err != nil {
		return refusal(StepMessage, err)
	}
	if _, err := data.Write(payload); err != nil {
		return refusal(StepMessage, err)
	}
	// Closing ends the message, and from then on the server may have taken it.
	if !release() {
		return fmt.Errorf("mail: %s: %w", StepMessage, ctx.Err())
	}
	release = context.AfterFunc(ctx, func() {
		if errors.Is(ctx.Err(), context.Canceled) {
			_ = wire.SetDeadline(time.Now().Add(s.answerWait))
		}
	})
	if err := data.Close(); err != nil {
		return refusal(StepMessage, err)
	}
	// The server has taken the message; a failed goodbye must not send it a second time.
	_ = client.Quit()
	return nil
}
