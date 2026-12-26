package dnsproof_test

import (
	"context"
	"errors"
	"net"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof"
	"github.com/u-nik/nacho-chat/apps/server/internal/dnsproof/dnstest"
)

func TestARecordWithTheValueProvesTheDomain(t *testing.T) {
	t.Parallel()
	const value = "KcbbO3hMfzPN2bbkgXh2rYr8bmZt1g4QeW0yCw3xq9Q"
	for name, tc := range map[string]struct {
		texts []string
		want  bool
	}{
		"alone":                    {[]string{value}, true},
		"next to another space's":  {[]string{"someone-else", value}, true},
		"with a space at its end":  {[]string{value + " "}, true},
		"another value":            {[]string{"someone-else"}, false},
		"the value as a part":      {[]string{"nacho=" + value}, false},
		"in another case":          {[]string{strings.ToLower(value)}, false},
		"no text at the name":      {nil, false},
		"a text of several pieces": {[]string{strings.Repeat("a", 600), value}, true},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			server := dnstest.New(t)
			server.Set("_nacho-verification.example.com", tc.texts...)
			got, err := dnsproof.With(server.Resolver()).Holds(t.Context(), "example.com", value)
			if err != nil || got != tc.want {
				t.Errorf("Holds = %t, %v, want %t", got, err, tc.want)
			}
		})
	}
}

// The checker asks for the one name below the domain, and never for it below a search domain of the machine.
func TestItAsksForTheOneNameBelowTheDomain(t *testing.T) {
	t.Parallel()
	server := dnstest.New(t)
	server.Set("_nacho-verification.example.com", "value")
	found, err := dnsproof.With(server.Resolver()).Holds(t.Context(), "team.example.com", "value")
	if err != nil || found {
		t.Errorf("a subdomain without a record of its own: %t, %v", found, err)
	}
	if asked := server.Asked(); len(asked) == 0 || slices.ContainsFunc(asked, func(name string) bool { return name != "_nacho-verification.team.example.com" }) {
		t.Errorf("asked for %q", asked)
	}
}

// A server that fails, and one that says nothing, do not mean that the record is gone.
func TestNoAnswerIsNoMissingRecord(t *testing.T) {
	t.Parallel()
	server := dnstest.New(t)
	server.Set("_nacho-verification.secret.example", "value")
	server.Fail(true)
	found, err := dnsproof.With(server.Resolver()).Holds(t.Context(), "secret.example", "value")
	if found || !errors.Is(err, dnsproof.ErrNoAnswer) {
		t.Errorf("a server that fails: %t, %v", found, err)
	}
	// It goes into the log: whose domain it is about does not.
	if err != nil && strings.Contains(err.Error(), "secret") {
		t.Errorf("the error names the domain: %v", err)
	}

	silent, err := (&net.ListenConfig{}).ListenPacket(t.Context(), "udp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = silent.Close() }()
	resolver := &net.Resolver{PreferGo: true, Dial: func(ctx context.Context, _, _ string) (net.Conn, error) {
		var dialer net.Dialer
		return dialer.DialContext(ctx, "udp", silent.LocalAddr().String())
	}}
	ctx, cancel := context.WithTimeout(t.Context(), dnsproof.Timeout/50)
	defer cancel()
	found, err = dnsproof.With(resolver).Holds(ctx, "secret.example", "value")
	if found || !errors.Is(err, dnsproof.ErrNoAnswer) || !errors.Is(err, context.DeadlineExceeded) {
		t.Errorf("a server that says nothing: %t, %v", found, err)
	}
}

// A packet that gets lost on the way is no DNS that says nothing: the question goes out again within the time limit.
func TestALostQuestionIsAskedAgain(t *testing.T) {
	t.Parallel()
	server := dnstest.New(t)
	server.Set("_nacho-verification.example.com", "value")
	server.Lose(1)
	begin := time.Now()
	found, err := dnsproof.With(server.Resolver()).Holds(t.Context(), "example.com", "value")
	if took := time.Since(begin); err != nil || !found || took >= dnsproof.Timeout {
		t.Errorf("Holds = %t, %v after %s, want the record within %s", found, err, took, dnsproof.Timeout)
	}
	if asked := server.Asked(); len(asked) != 2 {
		t.Errorf("asked %d times, want twice", len(asked))
	}
}

func TestTheRecordHasRoomBelowTheLongestDomain(t *testing.T) {
	t.Parallel()
	domain := strings.Repeat("a", dnsproof.MaxDomainLength)
	if length := len(dnsproof.Name(domain)); length != 253 {
		t.Errorf("the name of the record has %d characters, want 253", length)
	}
}
