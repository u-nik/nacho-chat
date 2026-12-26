// Package dnstest is a name server for tests: it answers over UDP, as those of the cluster do, with what a test has put
// there.
package dnstest

import (
	"context"
	"net"
	"slices"
	"strings"
	"sync"
	"testing"

	"golang.org/x/net/dns/dnsmessage"
)

// Server is a name server that knows nothing but what a test tells it.
type Server struct {
	connection net.PacketConn

	mu    sync.Mutex
	texts map[string][]string
	code  dnsmessage.RCode
	// lost is how many questions still go without an answer.
	lost  int
	asked []string
}

// New starts a name server that runs until the test ends.
func New(t testing.TB) *Server {
	t.Helper()
	connection, err := (&net.ListenConfig{}).ListenPacket(t.Context(), "udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	s := &Server{connection: connection, texts: map[string][]string{}}
	done := make(chan struct{})
	go func() {
		defer close(done)
		s.serve()
	}()
	t.Cleanup(func() {
		_ = connection.Close()
		<-done
	})
	return s
}

// Resolver asks this server and no other.
func (s *Server) Resolver() *net.Resolver {
	return &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var dialer net.Dialer
		return dialer.DialContext(ctx, "udp", s.connection.LocalAddr().String())
	}}
}

// Set makes texts the TXT records at name; without any, the name exists and has none.
func (s *Server) Set(name string, texts ...string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.texts[key(name)] = slices.Clone(texts)
}

// Clear removes name: the server says that it does not exist.
func (s *Server) Clear(name string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.texts, key(name))
}

// Fail makes the server answer every question with an error of its own (SERVFAIL), or no longer.
func (s *Server) Fail(fails bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.code = dnsmessage.RCodeSuccess
	if fails {
		s.code = dnsmessage.RCodeServerFailure
	}
}

// Lose makes the server say nothing to the next questions, this many of them.
func (s *Server) Lose(questions int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.lost = questions
}

// Asked returns the names somebody has asked for, in their order, a repetition included.
func (s *Server) Asked() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return slices.Clone(s.asked)
}

func key(name string) string {
	return strings.ToLower(strings.TrimSuffix(name, "."))
}

func (s *Server) serve() {
	buffer := make([]byte, 1500)
	for {
		n, from, err := s.connection.ReadFrom(buffer)
		if err != nil {
			return
		}
		if answer, ok := s.answer(buffer[:n]); ok {
			_, _ = s.connection.WriteTo(answer, from)
		}
	}
}

func (s *Server) answer(packet []byte) ([]byte, bool) {
	var question dnsmessage.Message
	if err := question.Unpack(packet); err != nil || len(question.Questions) != 1 {
		return nil, false
	}
	asked := question.Questions[0]
	s.mu.Lock()
	defer s.mu.Unlock()
	s.asked = append(s.asked, key(asked.Name.String()))
	if s.lost > 0 {
		s.lost--
		return nil, false
	}
	message := dnsmessage.Message{
		Header:    dnsmessage.Header{ID: question.ID, Response: true, RecursionDesired: true, RecursionAvailable: true, RCode: s.code},
		Questions: question.Questions,
	}
	texts, exists := s.texts[key(asked.Name.String())]
	switch {
	case s.code != dnsmessage.RCodeSuccess:
	case !exists:
		message.RCode = dnsmessage.RCodeNameError
	case asked.Type == dnsmessage.TypeTXT:
		for _, text := range texts {
			message.Answers = append(message.Answers, dnsmessage.Resource{
				Header: dnsmessage.ResourceHeader{Name: asked.Name, Type: dnsmessage.TypeTXT, Class: dnsmessage.ClassINET, TTL: 1},
				Body:   &dnsmessage.TXTResource{TXT: cut(text)},
			})
		}
	}
	packed, err := message.Pack()
	return packed, err == nil
}

// cut cuts a text into strings: a record is made of such of at most 255 bytes.
func cut(text string) []string {
	const longest = 255
	var parts []string
	for len(text) > longest {
		parts, text = append(parts, text[:longest]), text[longest:]
	}
	return append(parts, text)
}
