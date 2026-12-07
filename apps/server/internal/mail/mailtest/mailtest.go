// Package mailtest provides a sender for tests that keeps what it was given. Only tests import it.
package mailtest

import (
	"context"
	"errors"
	"sync"

	"github.com/u-nik/nacho-chat/apps/server/internal/mail"
)

// Outbox collects messages instead of sending them.
type Outbox struct {
	mu       sync.Mutex
	messages []mail.Message
	fail     bool
	refused  map[string]bool
}

var errUnreachable = errors.New("mailtest: mail server is unreachable")

func (o *Outbox) Send(_ context.Context, message mail.Message) error {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.fail {
		return errUnreachable
	}
	if o.refused[message.To] {
		return &mail.Refused{Step: mail.StepRecipient, Code: 550, Status: "5.1.1"}
	}
	o.messages = append(o.messages, message)
	return nil
}

// SetFail makes every Send fail the way an unreachable server does.
func (o *Outbox) SetFail(fail bool) {
	o.mu.Lock()
	defer o.mu.Unlock()
	o.fail = fail
}

// Refuse makes every Send to address fail the way a server does that knows no such mailbox.
func (o *Outbox) Refuse(address string) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if o.refused == nil {
		o.refused = map[string]bool{}
	}
	o.refused[address] = true
}

// Messages returns what has been sent so far, in order.
func (o *Outbox) Messages() []mail.Message {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]mail.Message(nil), o.messages...)
}

// To returns the messages sent to one address.
func (o *Outbox) To(address string) []mail.Message {
	var found []mail.Message
	for _, message := range o.Messages() {
		if message.To == address {
			found = append(found, message)
		}
	}
	return found
}
