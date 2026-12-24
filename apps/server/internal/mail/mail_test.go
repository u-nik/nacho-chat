package mail

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	netmail "net/mail"
	"strconv"
	"strings"
	"testing"
	"time"
)

// server speaks just enough SMTP to take one message and records what it was told.
type server struct {
	listener net.Listener
	done     chan struct{}
	from     string
	to       []string
	data     string
	// recipientReply and messageReply answer RCPT and the end of DATA when set, instead of accepting.
	recipientReply string
	messageReply   string
	// beforeData and beforeAnswer run before the server answers DATA and the end of the message.
	beforeData   func()
	beforeAnswer func()
}

func newServer(t *testing.T) *server {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &server{listener: listener, done: make(chan struct{})}
	t.Cleanup(func() { _ = listener.Close() })
	go s.serve()
	return s
}

func (s *server) serve() {
	defer close(s.done)
	conn, err := s.listener.Accept()
	if err != nil {
		return
	}
	defer func() { _ = conn.Close() }()
	reader := bufio.NewReader(conn)
	say := func(line string) { _, _ = io.WriteString(conn, line+"\r\n") }
	say("220 test")
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return
		}
		command := strings.ToUpper(strings.TrimSpace(line))
		switch {
		case strings.HasPrefix(command, "EHLO"):
			say("250 test")
		case strings.HasPrefix(command, "MAIL FROM:"):
			s.from = strings.TrimSpace(line[len("MAIL FROM:"):])
			say("250 ok")
		case strings.HasPrefix(command, "RCPT TO:"):
			if s.recipientReply != "" {
				say(s.recipientReply)
				continue
			}
			s.to = append(s.to, strings.TrimSpace(line[len("RCPT TO:"):]))
			say("250 ok")
		case command == "DATA":
			if s.beforeData != nil {
				s.beforeData()
			}
			say("354 go ahead")
			var data strings.Builder
			for {
				part, err := reader.ReadString('\n')
				if err != nil {
					return
				}
				if part == ".\r\n" {
					break
				}
				// A client doubles a dot at the start of a line; the server takes it away again.
				data.WriteString(strings.TrimPrefix(part, "."))
			}
			if s.beforeAnswer != nil {
				s.beforeAnswer()
			}
			if s.messageReply != "" {
				say(s.messageReply)
				continue
			}
			s.data = data.String()
			say("250 queued")
		case command == "QUIT":
			say("221 bye")
			return
		default:
			say("502 not implemented")
		}
	}
}

func (s *server) sender(t *testing.T) *SMTP {
	t.Helper()
	host, port, err := net.SplitHostPort(s.listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	number, err := strconv.Atoi(port)
	if err != nil {
		t.Fatal(err)
	}
	return NewSMTP(Config{Host: host, Port: uint16(number), Security: None, From: "no-reply@nacho.example", FromName: "Nacho"})
}

func (s *server) wait(t *testing.T) {
	t.Helper()
	select {
	case <-s.done:
	case <-time.After(5 * time.Second):
		t.Fatal("the conversation with the mail server did not end")
	}
}

func TestSendDeliversSubjectAndBodyUnharmed(t *testing.T) {
	fake := newServer(t)
	body := "Hallo,\n\nÄnderungen im Space „Größe & Maß“.\n.Eine Zeile, die mit einem Punkt beginnt.\n" +
		strings.Repeat("lang ", 40) + "\n"
	err := fake.sender(t).Send(context.Background(), Message{
		To:      "ada@example.com",
		Subject: "Einladung in den Space „Größe & Maß“",
		Body:    body,
	})
	if err != nil {
		t.Fatal(err)
	}
	fake.wait(t)

	if fake.from != "<no-reply@nacho.example>" || len(fake.to) != 1 || fake.to[0] != "<ada@example.com>" {
		t.Errorf("envelope: from %q to %q", fake.from, fake.to)
	}
	message, err := netmail.ReadMessage(strings.NewReader(fake.data))
	if err != nil {
		t.Fatal(err)
	}
	subject, err := new(mime.WordDecoder).DecodeHeader(message.Header.Get("Subject"))
	if err != nil || subject != "Einladung in den Space „Größe & Maß“" {
		t.Errorf("subject = %q (%v)", subject, err)
	}
	if got := message.Header.Get("From"); got != `"Nacho" <no-reply@nacho.example>` {
		t.Errorf("From = %q", got)
	}
	if got := message.Header.Get("To"); got != "ada@example.com" {
		t.Errorf("To = %q", got)
	}
	for _, name := range []string{"Date", "Message-Id", "Auto-Submitted"} {
		if message.Header.Get(name) == "" {
			t.Errorf("header %s is missing", name)
		}
	}
	decoded, err := io.ReadAll(quotedprintable.NewReader(message.Body))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.ReplaceAll(string(decoded), "\r\n", "\n"); got != body {
		t.Errorf("body arrived as\n%q\nwant\n%q", got, body)
	}
}

// Names of spaces end up in the subject. One with a line break must not become a header of its own.
func TestSendRefusesWhatWouldForgeHeaders(t *testing.T) {
	sender := NewSMTP(Config{Host: "127.0.0.1", Port: 1, Security: None, From: "no-reply@nacho.example", FromName: "Nacho"})
	for name, message := range map[string]Message{
		"subject with line break": {To: "ada@example.com", Subject: "Hi\r\nBcc: eve@example.com", Body: "x"},
		"recipient with name":     {To: "Ada <ada@example.com>", Subject: "Hi", Body: "x"},
		"recipient with header":   {To: "ada@example.com\r\nBcc: eve@example.com", Subject: "Hi", Body: "x"},
		"two recipients":          {To: "ada@example.com, eve@example.com", Subject: "Hi", Body: "x"},
		"no recipient":            {To: "", Subject: "Hi", Body: "x"},
	} {
		// Port 1 answers nobody: a message that got past the check would fail with a connection error instead.
		if err := sender.Send(context.Background(), message); err == nil || strings.Contains(err.Error(), "connect") {
			t.Errorf("%s: error = %v, want a refusal before any connection", name, err)
		}
	}
}

// What a mail server answers often repeats the address it refuses. The error ends up in the log and in the
// job queue, so it carries the codes and nothing of the text.
func TestSendReportsARefusalWithoutWhatTheServerSaid(t *testing.T) {
	for name, tc := range map[string]struct {
		prepare   func(*server)
		code      int
		status    string
		permanent bool
	}{
		"recipient unknown": {
			prepare:   func(s *server) { s.recipientReply = "550 5.1.1 <ada@example.com>: no such user here" },
			code:      550,
			status:    "5.1.1",
			permanent: true,
		},
		"recipient refused without a reason": {
			prepare: func(s *server) { s.recipientReply = "550 <ada@example.com>: no such user here" },
			code:    550,
		},
		// What Postfix answers to the recipient when it does not relay for the sender.
		"relay denied": {
			prepare: func(s *server) { s.recipientReply = "554 5.7.1 <ada@example.com>: Relay access denied" },
			code:    554,
			status:  "5.7.1",
		},
		"mailbox busy": {
			prepare: func(s *server) { s.recipientReply = "450 4.2.1 <ada@example.com>: try again later" },
			code:    450,
			status:  "4.2.1",
		},
		"message refused": {
			prepare: func(s *server) { s.messageReply = "554 5.7.1 message to ada@example.com looks like spam" },
			code:    554,
			status:  "5.7.1",
		},
		"server out of space": {
			prepare: func(s *server) { s.messageReply = "452 4.3.1 insufficient storage" },
			code:    452,
			status:  "4.3.1",
		},
	} {
		t.Run(name, func(t *testing.T) {
			fake := newServer(t)
			tc.prepare(fake)
			err := fake.sender(t).Send(context.Background(), Message{To: "ada@example.com", Subject: "Hi", Body: "x"})
			var refused *Refused
			if !errors.As(err, &refused) || refused.Code != tc.code || refused.Status != tc.status {
				t.Fatalf("error = %v, want a refusal with code %d and status %q", err, tc.code, tc.status)
			}
			if Permanent(err) != tc.permanent {
				t.Errorf("Permanent = %v, want %v", Permanent(err), tc.permanent)
			}
			for _, leaked := range []string{"ada@example.com", "no such user", "Relay", "spam", "later", "storage"} {
				if strings.Contains(err.Error(), leaked) {
					t.Errorf("error %q repeats %q from the answer of the server", err, leaked)
				}
			}
		})
	}
}

// A message is given up only when the server says that the address is the reason. A 5xx alone does not
// say so: servers answer the recipient with one as well when sender, relay or quota are the problem, and
// that is a mistake in the configuration. The messages of that time go through once it is fixed.
func TestPermanentGivesUpOnlyOnAnAddressTheServerCallsDead(t *testing.T) {
	for name, tc := range map[string]struct {
		err  error
		want bool
	}{
		"no such mailbox":            {&Refused{Step: StepRecipient, Code: 550, Status: "5.1.1"}, true},
		"no such domain":             {&Refused{Step: StepRecipient, Code: 550, Status: "5.1.2"}, true},
		"domain takes no mail":       {&Refused{Step: StepRecipient, Code: 556, Status: "5.1.10"}, true},
		"mailbox closed":             {&Refused{Step: StepRecipient, Code: 550, Status: "5.2.1"}, true},
		"wrapped":                    {fmt.Errorf("send notice: %w", &Refused{Step: StepRecipient, Code: 551, Status: "5.1.6"}), true},
		"recipient without a reason": {&Refused{Step: StepRecipient, Code: 550}, false},
		"relay denied":               {&Refused{Step: StepRecipient, Code: 554, Status: "5.7.1"}, false},
		"mailbox full":               {&Refused{Step: StepRecipient, Code: 552, Status: "5.2.2"}, false},
		"sender unknown":             {&Refused{Step: StepRecipient, Code: 550, Status: "5.1.8"}, false},
		"not for good":               {&Refused{Step: StepRecipient, Code: 451, Status: "4.1.1"}, false},
		"message refused":            {&Refused{Step: StepMessage, Code: 554, Status: "5.7.1"}, false},
		"sign-in":                    {&Refused{Step: "sign-in", Code: 535, Status: "5.7.8"}, false},
		"sender":                     {&Refused{Step: "sender", Code: 550, Status: "5.1.1"}, false},
		"no connection":              {errors.New("mail: connect: connection refused"), false},
		"nothing wrong":              {nil, false},
		"context is over":            {context.DeadlineExceeded, false},
	} {
		if got := Permanent(tc.err); got != tc.want {
			t.Errorf("%s: Permanent = %v, want %v", name, got, tc.want)
		}
	}
}

// A server that accepts the connection and then says nothing must not hold a job forever.
func TestSendGivesUpOnASilentServer(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = listener.Close() }()
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	number, _ := strconv.Atoi(port)
	sender := NewSMTP(Config{Host: host, Port: uint16(number), Security: None, From: "no-reply@nacho.example"})

	ctx, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	finished := make(chan error, 1)
	go func() { finished <- sender.Send(ctx, Message{To: "ada@example.com", Subject: "Hi", Body: "x"}) }()
	select {
	case err := <-finished:
		if err == nil {
			t.Fatal("sending to a silent server succeeded")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("sending did not stop at the deadline of its context")
	}
}

// A pod that stops cancels the email it is sending. As long as the server does not have all of it, the sender breaks off
// at once, and nothing was sent.
func TestSendBreaksOffWhenCancelledBeforeTheServerHasTheMessage(t *testing.T) {
	s := newServer(t)
	ctx, cancel := context.WithCancel(t.Context())
	held := make(chan struct{})
	s.beforeData = func() {
		cancel()
		<-held
	}
	started := time.Now()
	err := s.sender(t).Send(ctx, Message{To: "ada@example.com", Subject: "Hi", Body: "x"})
	if err == nil {
		t.Fatal("a cancelled message counts as sent")
	}
	if took := time.Since(started); took > 2*time.Second {
		t.Errorf("breaking off took %s", took)
	}
	close(held)
	s.wait(t)
	if s.data != "" {
		t.Errorf("the server took the message %q", s.data)
	}
}

// A server that has the whole message may have taken it. The sender hears it out although it is cancelled: otherwise the
// message would go out a second time.
func TestSendHearsTheAnswerToACompleteMessageAlsoWhenCancelled(t *testing.T) {
	for reply, sent := range map[string]bool{"": true, "451 4.3.0 try again later": false} {
		s := newServer(t)
		ctx, cancel := context.WithCancel(t.Context())
		s.messageReply = reply
		s.beforeAnswer = func() {
			cancel()
			time.Sleep(300 * time.Millisecond)
		}
		err := s.sender(t).Send(ctx, Message{To: "ada@example.com", Subject: "Hi", Body: "x"})
		if (err == nil) != sent {
			t.Errorf("the server answered %q: Send = %v", reply, err)
		}
		s.wait(t)
	}
}

// Nobody waits for a server that never answers.
func TestSendDoesNotWaitForeverForTheAnswerWhenCancelled(t *testing.T) {
	s := newServer(t)
	ctx, cancel := context.WithCancel(t.Context())
	held := make(chan struct{})
	t.Cleanup(func() { close(held) })
	s.beforeAnswer = func() {
		cancel()
		<-held
	}
	sender := s.sender(t)
	sender.answerWait = 400 * time.Millisecond
	started := time.Now()
	if err := sender.Send(ctx, Message{To: "ada@example.com", Subject: "Hi", Body: "x"}); err == nil {
		t.Fatal("a message without an answer counts as sent")
	}
	if took := time.Since(started); took < sender.answerWait || took > sender.answerWait+3*time.Second {
		t.Errorf("the sender waited %s, want about %s", took, sender.answerWait)
	}
}

// StartTLS is a promise: a server that does not offer it gets no message in the clear.
func TestSendDoesNotFallBackToPlainText(t *testing.T) {
	fake := newServer(t)
	sender := fake.sender(t)
	sender.config.Security = StartTLS
	if err := sender.Send(context.Background(), Message{To: "ada@example.com", Subject: "Hi", Body: "x"}); err == nil {
		t.Fatal("message was sent although the server offers no TLS")
	}
	if fake.data != "" {
		t.Error("the server received the message in the clear")
	}
}
