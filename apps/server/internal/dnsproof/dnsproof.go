// Package dnsproof asks the DNS whether somebody has a domain: whoever has it can put a value there, and nobody else
// (docs/specification.md 3.34). It asks for TXT records at one fixed name below the domain and for nothing else.
package dnsproof

import (
	"context"
	"errors"
	"net"
	"slices"
	"strings"
	"time"
)

const (
	// Label is the name below the domain that holds the record.
	Label = "_nacho-verification"
	// Timeout is how long one question may take, with every attempt.
	Timeout = 5 * time.Second
	// attempts is how often it is asked while no answer comes, each time with an equal part of Timeout: over UDP a single
	// lost packet would otherwise look like a DNS that says nothing. The resolver would ask again by itself, but only
	// after 5 s, the time limit it gives each attempt where /etc/resolv.conf names none.
	attempts = 2
	// maxNameLength is how long a name in the DNS may be, without the dot at its end.
	maxNameLength = 253
	// MaxDomainLength is how long a domain may be for the record to have room below it.
	MaxDomainLength = maxNameLength - len(Label) - 1
)

// Resolver looks up the texts at a name; net.Resolver is one.
type Resolver interface {
	LookupTXT(ctx context.Context, name string) ([]string, error)
}

// Checker looks up the records.
type Checker struct {
	resolver Resolver
}

// New returns a checker that asks the name servers of the pod. They are those of the cluster, which ask the servers of
// the domain; the checker itself connects to nobody that a domain names.
func New() *Checker {
	// Go's own resolver takes the deadline of the context seriously, and tells a name without a record from a server
	// that gives no answer.
	return With(&net.Resolver{PreferGo: true})
}

// With returns a checker that asks resolver.
func With(resolver Resolver) *Checker {
	return &Checker{resolver: resolver}
}

// Name is where the record of domain belongs. domain is in Punycode.
func Name(domain string) string {
	return Label + "." + domain
}

// ErrNoAnswer means that the DNS did not say whether there is a record. It names neither the domain nor the server.
var ErrNoAnswer = errors.New("the DNS gave no answer")

// Holds reports whether a TXT record at the name of domain holds value. An error means that there was no answer, which
// says nothing about the record: a time limit, a server that fails, a pod without a way to its name server.
func (c *Checker) Holds(ctx context.Context, domain, value string) (bool, error) {
	var texts []string
	var err error
	for range attempts {
		texts, err = c.ask(ctx, domain)
		if !errors.Is(err, context.DeadlineExceeded) || ctx.Err() != nil {
			break
		}
	}
	// Several Spaces may prove the same domain, each with a record of its own.
	return slices.ContainsFunc(texts, func(text string) bool { return strings.TrimSpace(text) == value }), err
}

// ask asks once for the texts at the name of domain; none if the name does not exist or has no TXT record.
func (c *Checker) ask(ctx context.Context, domain string) ([]string, error) {
	ctx, cancel := context.WithTimeout(ctx, Timeout/attempts)
	defer cancel()
	// The dot at the end keeps the resolver from trying the name below the search domains of the cluster.
	texts, err := c.resolver.LookupTXT(ctx, Name(domain)+".")
	var refused *net.DNSError
	switch {
	case err == nil:
		return texts, nil
	case errors.As(err, &refused) && refused.IsNotFound:
		return nil, nil
	case refused != nil && refused.IsTimeout, errors.Is(err, context.DeadlineExceeded):
		return nil, errors.Join(ErrNoAnswer, context.DeadlineExceeded)
	default:
		return nil, ErrNoAnswer
	}
}
